# Photos library read model

Photos stores its derived library in the disposable file index (`index.db`):
authorized file locations, selected Live Photo pairs, active pairs per Home/Trash,
and visible logical items. `library-sql.ts` remains the authoritative definition
of authorization, canonical locations, pairing and presentation fields.
`read-model.ts` evaluates those stages when their inputs change and replaces the
affected rows in the same transaction. Reads use the stored rows and their
indexes. Item details join the original metadata for EXIF and read the source name
from `photos_sources`. Renaming a source does not rebuild the library.

The timeline indexes cover account, Home/Trash, Hidden, date and stable item ID;
separate indexes support kind, subtype and Favorites. Every read asks for hidden
items or leaves them out, so Hidden follows Home/Trash in each of them (file-index
v29). The summary index contains all count and date-grouping inputs. Summary and album queries use the stored table directly,
so SQLite can keep their joins indexed. Filtered pages count before hydrating a
bounded page. Search keeps the existing full-text indexes and account-scoped
location checks.

## Reader workers

Files and Photos share **two reader threads**: one reserved for quick requests
and one that serves both quick and bulk work. Files search, folder-size scans,
full-index diagnostics, Photos text search, summaries, source totals, album lists,
album/source-filtered neighbors and bulk item resolution (over 200 IDs or an
unbounded file list) use the shared reader. Album lists aggregate memberships and
choose covers; filtered neighbors materialize the matching collection. Neither
can occupy the reader reserved for quick requests. Paged album/source browsing
without text search and neighbors without album/source/text filters remain quick
requests, which can use both readers when capacity is available. The map's
points, and lists and neighbors narrowed to a stretch of the map (`bounds`), use
the shared reader too: no index knows where anything was taken, so they read the
library.

Two readers balance responsiveness with limited RAM. Device tests using SQLite's
default cache found that reserving one reader removed most thumbnail queuing
during slow reads at roughly half the warmed memory of four readers. Larger
pools improved some bulk workloads but did not provide a consistent overall win.
A dedicated slow-only reader slightly improved cache reuse but made point-read
bursts slower by limiting them to one reader, so the shared reader can help with those bursts.

Standalone persistent-table reads run on these read-only connections: Photos
browsing/media locations, Files entry lookups and recents, thumbnail-cache checks,
and enrichment lookups. Fuzzy matching also executes on the reader thread. Files
and enrichment reads do not enter the writer queue or require Photos to be
available. Query results are discarded if their indexed root changes in flight.

The existing file-index worker still owns writes and the reads within those write
operations, migrations/recovery, and its connection-private temporary scheduling
tables. Upload preparation, source removal, thumbnail repair and publication
remain coordinated there. Background work selection and its in-memory reservation
are serialized separately, so two background jobs cannot claim the same item.

Photos reads first reserve a reader, then briefly enter the writer's mutation
queue to drain projection journals (and indexing counters when requested). The
reader opens and pins snapshots of both attached databases before acknowledging
readiness. The writer then resumes while the query executes. This prevents mixing
an old index projection with newer durable Photos state. Files reads use an
independent index snapshot without this writer handshake. Each request releases
its transaction before returning a result; later requests see subsequent commits.

Root-scan writes use background priority. Photos preparation keeps the default
priority shared by user mutations, so it can pass a queued scan batch without
overtaking an earlier favorite or album edit in the writer queue. This changes
which queued operation runs next; it cannot interrupt a running write or shorten
projection maintenance. Sustained foreground traffic can delay background scans.

Bulk requests queue for the shared reader; quick requests can also use the
reserved reader. This protects lookup latency while limiting concurrent bulk
queries to one. Execution is limited by the worker count, while
waiting requests are retained: a normal Files search can fan out to hundreds of
thumbnail lookups, and rejecting excess reads would silently omit metadata from
the response. Files entry lookups and on-demand thumbnail metadata share a higher
priority than background enrichment. Equal-priority requests are FIFO, so newer
thumbnail lookups cannot repeatedly overtake an earlier file lookup. Existing
thumbnail requests still run before later file lookups at the same priority.

Both workers start before the file index becomes available, moving module loading
and connection setup out of the first browsing request. This allocates worker
heaps at startup; SQLite page caches and prepared statements still fill on demand,
using SQLite's default page-cache setting. Startup and snapshot acknowledgment
have deadlines. A partial startup closes all readers and uses the index's existing
recovery path; later worker failures reject affected requests and subsequent work
starts a replacement in the same group. Shutdown and rebuild stop readers before
replacing database files. `FileIndex.status().readers` reports thread IDs and
active/queued counts. Long reads can delay WAL checkpoints. Photos preparation and
rebuilds still run on the writer, so sustained ingestion can still delay reads.
No schema migration is needed.

## Maintaining consistency

Existing file-index hooks refresh eagerly. Persistent change journals in **each**
database also record relevant entry/metadata/root changes and durable Photos state,
source and resource changes. This covers metadata tint updates and mutations made
while Photos is unavailable. Every stored-library read calls `syncPendingChanges`
before looking up data. When the journals are empty and generation markers match,
this performs only small state checks; it does not rescan the library.

Incremental refresh walks both the current exact-ID/fallback dependency graph and
previously stored pair edges. Old edges preserve dependencies after a motion is
deleted or its metadata changes. Expand dependencies before replacing pair rows,
then process bounded batches. Replacing only the directly changed hash can leave
another photo's companion or visibility stale. Album membership stays in its
durable table; Favorites and Hidden update both durable state and stored rows
directly. Hidden is stored only on Home rows: what is in Trash is never hidden.
Someone whose photos are hidden is marked in `photos_people.hides_photos` (Photos
schema v15), which is read when a content's faces are placed.

Scope changes and large recovery operations rebuild an account's projection.
Rebuilds preserve the durable favorites, hidden items, albums and backup identities in
`umbrel.db`. File-index schema v18 has an initialization marker for first-time
backfill, including when the disposable index is recreated. Photos schema v8
adds the durable change journals. Startup checks the existing generation markers
in both databases and rebuilds all accounts when they differ, repairing the
split-commit outcome possible for attached WAL databases. Journal changes,
projection updates, timeline dates and generation changes participate in the same
transaction and roll back together.

Startup uses the same 32,768-hash threshold as ordinary incremental maintenance;
128 is the processing batch size, not a reason to rebuild an entire account.
Explicit scope changes, uninitialized projections and mismatched generation
markers still require a full rebuild regardless of the pending-hash count.

Photos file moves resolve the destination's content identity and metadata before
acknowledging completion. A watcher may remove the source entry before the move
hint arrives, and orphan cleanup may reclaim its derived metadata. The destination
reuses existing content/metadata where available and otherwise prepares it again.
This keeps delete/restore results immediately addressable without relying on a
later background enrichment pass.

## Sharing between accounts

What another account shares is stored as rows of the receiver's own library:
`photos_library_items` and `photos_library_locations` carry a nullable
`shared_owner_id`, NULL for the account's own rows. A shared row is a copy of
its owner's row with `source_type = 'account'`, `source_id = 'account:<who
shares it>'` and no paths, so every read above serves shared items with the
queries it already had. `shared_owner_id` ends each listing index, so "only
mine" (`Filter.mine`) is answered from the index. A device where nobody shares
anything stores no such rows.

Who shares what is durable state in `umbrel.db`: `photos_album_members` (one
row per account an album is shared with), `photos_library_shares`, and
`photos_albums.shared_with_everyone`. Triggers on those tables and on
`photos_album_items` journal the affected content hashes into
`photos_read_model_dirty_shares`; an empty hash means "everything". A refresh of
an account's own rows journals the same hashes, since what others see is derived
from them.

`PhotosReadModel.refreshShared` drains that journal after the own-row refresh.
It computes visibility per content from its owner outward with a recursive
query: library shares pass on the owner's own rows, album items are visible to
everyone in the album while whoever added them can see them, and so on along
the chain. Starting from the owner means a loop of shares cannot keep a revoked
item alive. It then stages the shared rows of the affected hashes, or of every
account when the journal says everything, and writes only the rows that differ
from what is stored: sharing a library costs its rows once, and a rebuild that
changes nothing rewrites none of them. Rows an account loses are recorded so the
faces it had placed from them are deleted.

An account's own row always wins: a shared row is not written where the
account has the same content in its Home, and the own-row refresh removes a
shared row when the account gains a copy.

Bytes are never served from a stored row alone. `resolveItem` answers with
`owner: {accountId, revision}` for a shared item, and `openPhotoItem` opens the
file as that account and rejects it unless it still matches the revision.

Account creation adds the account to albums shared with everyone
(`Photos.addAccount`), and startup removes sharing rows that name accounts that
no longer exist. An account made while Photos is unavailable is made without
them.

Sharing is durable schema **14** (the two tables, `shared_with_everyone`,
`photos_album_items.added_by` backfilled with each album's owner, and the
journal triggers) and file-index schema **29** (`shared_owner_id` on the two
library tables and at the end of the listing indexes, which are rebuilt in
place; stored library rows are kept).

## Upgrade and rollback (2.0 rollout)

The final file-index schema is **22** and the durable Photos schema is **11**.
Schema 19 adds stored indexing counters. Schema 20 removes the duplicated source
name; durable schema 9 replaces the v8 source-update trigger so name-only changes
do not invalidate the account. Existing v18/v19 indexes upgrade in place, and the
source-name migration preserves their stored library rows.

Durable schema 10 records the platform each phone's app reports. Schema 11 adds
two columns to iPhone backup receipts: the PhotoKit cloud identifier and resource
role a newer app reports. An index over the cloud identifier serves claims by a
phone continuing another's backup. Existing receipts upgrade in place with no
cloud identifier. Neither column is a library input, so the upgrade changes no
stored library rows.

File-index schema 22 changes no tables. Media without an embedded date now uses
its source date, else the earlier of its modification and birth dates, so the migration
journals exactly those items and the next Photos sync recomputes their stored
dates through ordinary incremental maintenance, or one account rebuild above the
usual threshold. Schema 21 adds directory sizes for Files.

On the first upgrade from a build without stored library tables, startup builds
the projection and indexing counters from the existing index. This is synchronous
work in the shared file-index worker and delays Photos readiness. Expect a longer
first Photos startup on large libraries; do not describe it as a repeated cost on
every boot. Index recreation, recovery and scope changes can also require a rebuild.
See the [review follow-up measurements](../../../scripts/benchmarks/photos-read-model/review-followup.md)
for the measured cost and its limits.

**OS rollback does not roll back persistent application data.** Existing Photos
migration policy rejects a durable schema newer than the running code understands,
preserving `umbrel.db` rather than deleting it or guessing how to downgrade it.
After this update, a fallback build supporting only Photos schema 10 or earlier
therefore cannot serve Photos. The disposable file index can be recreated by older code;
ordinary Files indexing remains available when Photos is unavailable.

For a 2.0 rollout, retain a supported pre-upgrade data backup if a data rollback is
required. To recover Photos after an OS fallback, return to a build supporting the
upgraded schema, or restore a matching pre-upgrade backup through the supported
restore procedure. Restoring older data loses changes made since that backup.
Never lower schema-version records or delete `umbrel.db` to force a downgrade:
it contains shared durable data, including Photos favorites, albums and backup
identities. Automatic Photos schema downgrades remain unsupported.

When adding a new input to the library projection, update its journal trigger and
eager maintenance path. Keep non-library activity out of the journals. Add a new
migration when changing the stored schema or projection semantics so existing
installations rebuild the affected data.

[Benchmark results and reproduction](../../../scripts/benchmarks/photos-read-model/README.md)
include every read case and the additional write/storage costs.
