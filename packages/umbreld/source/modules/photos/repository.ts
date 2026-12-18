import {randomUUID} from 'node:crypto'
import nodePath from 'node:path'

import type DatabaseTypes from 'better-sqlite3'

import {placeColumn, type Place} from '../files/places.ts'
import {contentHits, contentInsights, rankHits} from '../search/hits.ts'
import {NOTED, nameStrength} from '../search/names.ts'
import {
	INDEXING_KINDS,
	SHARED_PHOTO_PATH_PREFIX,
	type IndexingKind,
	type SearchRead,
	type SearchReadResult,
} from '../search/types.ts'
import {foldSearchName} from '../files/file-index/migrations.ts'
import {floorToTenthPercent} from '../utilities/progress.ts'
import PhotosIndexingStatus from './indexing-status.ts'
import {
	contentsOfPeople,
	dismissSuggestion,
	facesAvailable,
	keptHidden,
	listHiddenPeople,
	listPeople,
	mergePeople,
	PeopleAssigner,
	peopleOfItem,
	removePersonContents,
	renamePerson,
	setPersonCover,
	setPeopleHidePhotos,
	setPersonHidden,
	stopHidingPhotos,
	suggestions,
	type PeopleChange,
} from './people.ts'
import {photoSourceTypeSql, sourceScopeSql} from './library-sql.ts'
import PhotosReadModel, {photoLibraryCte} from './read-model.ts'
import type {
	PhotoAlbum,
	PhotoBackupCloudIdentity,
	PhotoBackupLocation,
	PhotoBounds,
	PhotoFilter,
	PhotoIndexingState,
	PhotoItem,
	PhotoItemDetail,
	PhotoScopeMode,
	PhotoSharingChange as SharingChange,
	PhotoSource,
	PhotoSourceType,
} from './types.ts'
import {MAP_POINT_BYTES, MAP_POINT_FLAGS, MAP_POINTS_HEADER_BYTES} from './types.ts'

type Database = DatabaseTypes.Database

type ItemRow = {
	id: string
	kind: 'photo' | 'video'
	sub_kind: 'live' | 'panorama' | 'screenshot' | 'spherical' | null
	taken_at: number
	taken_at_offset_minutes: number | null
	width: number
	height: number
	duration_ms: number | null
	is_favorite: number
	tint: number | null
	shared_by: string | null
}

type ItemDetailRow = ItemRow & {
	file_name: string
	size_bytes: number
	source_id: string
	source_name: string | null
	source_type: PhotoSourceType
	root_virtual_path: string | null
	relative_path: string | null
	created_at: number
	imported_at: number
	camera_make: string | null
	camera_model: string | null
	lens: string | null
	focal_length: string | null
	aperture: string | null
	exposure: string | null
	iso: number | null
	latitude: number | null
	longitude: number | null
	altitude: number | null
	user_comment: string | null
}

type MapPointRow = [
	hash: Buffer,
	latitude: number | null,
	longitude: number | null,
	takenAt: number,
	favorite: number,
	kind: 'photo' | 'video',
	subKind: NonNullable<ItemRow['sub_kind']> | null,
	tint: number | null,
]

type Query = {sql: string; parameters: unknown[]}

// An item's file. `owner` is there for one another account shares: the
// account whose file it is, and the revision the file must still be.
export type ResolvedItem = {
	id: string
	path: string
	modifiedMs?: number
	owner?: {accountId: string; revision: {inode: string; size: number; modifiedNs: string; ctimeNs: string}}
}
type PhotoRootKind = 'home' | 'trash'

const HASH_PATTERN = /^[a-f0-9]{64}$/
const UNKNOWN_EFFECTIVE_TAKEN_AT = -8_640_000_000_000_000
const TARGETED_HASH_BATCH_SIZE = 128
const ACCOUNT_WIDE_REFRESH_THRESHOLD = 32_768
const PHOTO_LIBRARY_CTE = photoLibraryCte()

// The library read in the table's own order, for a stretch of map: no index
// knows where anything was taken, so every row is looked at, and unprompted
// the planner fetches them one by one in the timeline's order, ~10× slower.
const PHOTO_LIBRARY_SCAN_CTE = photoLibraryCte(0, false, 'NOT INDEXED')

// The library read for a list of photos by hash. Unprompted, the planner
// walks the whole timeline in search of them: its index matches on more
// columns (the root, and whether it is hidden) than the one by hash.
const PHOTO_LIBRARY_BY_HASH_CTE = photoLibraryCte(0, false, 'INDEXED BY photos_library_items_key')

// The bytes removing a source with its items moves to Trash: ones no other
// source has a receipt for, with no other copy in Home. Takes the account and
// the source.
const SOURCE_EXCLUSIVE_RESOURCES_CTE = `exclusive_resources AS (
	SELECT DISTINCT resource.content_hash
	FROM umbrel.photos_source_resources AS resource
	WHERE resource.account_id = ? AND resource.source_id = ?
		AND NOT EXISTS (
			SELECT 1 FROM umbrel.photos_source_resources AS other
			WHERE other.account_id = resource.account_id
				AND other.content_hash = resource.content_hash
				AND other.source_id <> resource.source_id
		)
		AND 1 = (
			SELECT COUNT(*) FROM contents
			JOIN entries ON entries.content_id = contents.id
			JOIN index_roots ON index_roots.id = entries.root_id
			WHERE contents.blake3 = resource.content_hash
				AND index_roots.owner_id = resource.account_id
				AND index_roots.kind = 'home'
				AND entries.type = 'file' AND entries.hidden = 0
		)
)`

// Whoever shared an item with the account is in its source (see
// PhotosReadModel.refreshShared)
const SHARED_SOURCE_PREFIX = 'account:'
const ITEM_SELECT = `
	SELECT id, kind, logical_sub_kind AS sub_kind, logical_taken_at AS taken_at,
		taken_at_offset_minutes, width, height, duration_ms, is_favorite, tint,
		CASE WHEN shared_owner_id IS NOT NULL THEN substr(source_id, ${SHARED_SOURCE_PREFIX.length + 1}) END AS shared_by`

// Whether an account is in an album: it is its own, or is shared with it.
// Takes the account twice.
const inAlbum = (album: string, account = '?') => `(${album}.account_id = ${account} OR EXISTS (
	SELECT 1 FROM umbrel.photos_album_members AS album_member
	WHERE album_member.album_id = ${album}.id AND album_member.account_id = ${account}))`
// What is in an album, of what an account's library holds: what someone in
// it added (as `added`) and can still see themselves, outside Hidden
const addedItemVisible = (account: string) => `(added.added_by = ${account} OR EXISTS (
	SELECT 1 FROM photos_library_items AS theirs INDEXED BY photos_library_items_key
	WHERE theirs.account_id = added.added_by AND theirs.content_hash = added.content_hash
		AND theirs.root_kind = 'home' AND theirs.is_hidden = 0))`

export default class PhotosRepository {
	#readModel = new PhotosReadModel()
	#indexingStatus = new PhotosIndexingStatus()
	#people = new PeopleAssigner()
	#preparedStatements = new WeakMap<Database, Map<string, DatabaseTypes.Statement>>()
	#readonly: boolean

	constructor({readonly = false}: {readonly?: boolean} = {}) {
		this.#readonly = readonly
	}

	// The writer runs maintenance before handing a consistent snapshot to a
	// reader. Reader connections cannot create sources or update projections.
	prepareRead(database: Database, accountId: string, indexing = false) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		if (indexing) this.#indexingStatus.sync(database)
	}

	// trace, when given, is called after each statement that can be slow on a large
	// library, so a sync that never finishes shows which statement it's stuck in.
	syncAll(database: Database, accountId?: string, trace?: (message: string) => void): boolean {
		if (!database.inTransaction) return database.transaction(() => this.syncAll(database, accountId, trace)).immediate()
		let stepStartedAt = performance.now()
		const step = (message: string) => {
			if (!trace) return
			trace(`Photos sync: ${message} in ${Math.round(performance.now() - stepStartedAt)}ms`)
			stepStartedAt = performance.now()
		}
		const projectionRecovery =
			!this.#projectionGenerationMatches(database) ||
			!(
				database.prepare('SELECT initialized FROM main.photos_read_model_state WHERE id = 1').get() as {
					initialized: number
				}
			).initialized
		const accounts = database
			.prepare(
				`SELECT DISTINCT owner_id FROM index_roots
				WHERE kind IN ('home', 'trash')`,
			)
			.all() as Array<{owner_id: string}>
		step(`checked state (projection recovery ${projectionRecovery}, ${accounts.length} accounts)`)
		let changed = projectionRecovery
		for (const [index, {owner_id: ownerId}] of accounts.entries()) {
			const account = `account ${index + 1}`
			const sourceId = this.#ensureSource(database, ownerId)
			const hasReadyHomeMedia = Boolean(
				database
					.prepare(
						`SELECT 1 FROM index_roots
						JOIN entries ON entries.root_id = index_roots.id
						JOIN media_metadata ON media_metadata.content_id = entries.content_id
							AND media_metadata.state = 'ready'
						WHERE index_roots.owner_id = ? AND index_roots.kind = 'home'
							AND entries.type = 'file' AND entries.hidden = 0 LIMIT 1`,
					)
					.get(ownerId),
			)
			step(`${account} has ready Home media ${hasReadyHomeMedia}`)
			if (!hasReadyHomeMedia) {
				// A rebuilt disposable index must not inherit visible timeline rows
				// from durable state before its replacement metadata is ready.
				database
					.prepare(
						`UPDATE umbrel.photos_content_state SET effective_taken_at = NULL
						WHERE account_id = ? AND effective_taken_at IS NOT NULL
							AND effective_taken_at <> ?`,
					)
					.run(ownerId, UNKNOWN_EFFECTIVE_TAKEN_AT)
				step(`${account} cleared timeline dates`)
			}
			const requiresBackfill = Boolean(
				database
					.prepare(
						`SELECT 1 FROM umbrel.photos_content_state
						WHERE account_id = ? AND effective_taken_at = ? LIMIT 1`,
					)
					.get(ownerId, UNKNOWN_EFFECTIVE_TAKEN_AT),
			)
			step(`${account} requires backfill ${requiresBackfill}`)
			const inserted = database
				.prepare(
					`INSERT INTO umbrel.photos_content_state(
						account_id, content_hash, source_id, is_favorite, imported_at
					)
					SELECT ?, contents.blake3, ?, 0, MIN(contents.created_at)
					FROM index_roots
					JOIN entries ON entries.root_id = index_roots.id
					JOIN contents ON contents.id = entries.content_id
					JOIN media_metadata ON media_metadata.content_id = contents.id
					WHERE index_roots.owner_id = ? AND index_roots.kind IN ('home', 'trash')
						AND entries.type = 'file' AND entries.hidden = 0
					GROUP BY contents.blake3
					ON CONFLICT(account_id, content_hash) DO NOTHING
					RETURNING content_hash`,
				)
				.all(ownerId, sourceId, ownerId) as Array<{content_hash: Buffer}>
			step(`${account} added ${inserted.length} items`)
			changed = inserted.length > 0 || changed
			const dirtyAccount = database
				.prepare(
					`SELECT 1 FROM main.photos_read_model_dirty_accounts WHERE account_id = ?
				UNION ALL SELECT 1 FROM umbrel.photos_read_model_dirty_accounts WHERE account_id = ? LIMIT 1`,
				)
				.get(ownerId, ownerId)
			const dirtyHashes = (
				database
					.prepare(
						`SELECT content_hash FROM main.photos_read_model_dirty_contents WHERE account_id = ?
				UNION SELECT content_hash FROM umbrel.photos_read_model_dirty_contents WHERE account_id = ?`,
					)
					.all(ownerId, ownerId) as Array<{content_hash: Buffer}>
			).map(({content_hash}) => content_hash)
			const refreshHashes = uniqueBuffers([...inserted.map(({content_hash}) => content_hash), ...dirtyHashes])
			step(`${account} found ${dirtyHashes.length} changed items (whole account changed ${Boolean(dirtyAccount)})`)
			changed = changed || Boolean(dirtyAccount) || refreshHashes.length > 0
			if (
				projectionRecovery ||
				dirtyAccount ||
				requiresBackfill ||
				refreshHashes.length > ACCOUNT_WIDE_REFRESH_THRESHOLD
			) {
				this.#refreshEffectiveTakenAt(database, ownerId, undefined, false, trace)
				step(`${account} rebuilt library`)
			} else if (refreshHashes.length > 0) {
				this.#refreshEffectiveTakenAt(database, ownerId, refreshHashes, false)
				step(`${account} refreshed ${refreshHashes.length} items`)
			}
		}
		const orphaned = database
			.prepare(
				`SELECT DISTINCT account_id FROM (
			SELECT account_id FROM photos_library_items UNION SELECT account_id FROM photos_library_locations
			UNION SELECT account_id FROM main.photos_read_model_dirty_accounts UNION SELECT account_id FROM main.photos_read_model_dirty_contents
			UNION SELECT account_id FROM umbrel.photos_read_model_dirty_accounts UNION SELECT account_id FROM umbrel.photos_read_model_dirty_contents
		) WHERE account_id NOT IN (SELECT owner_id FROM index_roots WHERE kind IN ('home', 'trash'))`,
			)
			.all() as Array<{account_id: string}>
		for (const {account_id: ownerId} of orphaned) this.#readModel.removeAccount(database, ownerId)
		step(`removed ${orphaned.length} orphaned accounts`)
		changed = changed || orphaned.length > 0
		// A projection that is being recovered may hold what was shared before
		// whatever it missed, so all of it is worked out again
		const shared = this.#refreshShared(database, projectionRecovery)
		step(`refreshed what ${shared.length} accounts are shared`)
		changed = changed || shared.length > 0
		database.exec('UPDATE main.photos_read_model_state SET initialized = 1 WHERE id = 1')
		if (changed) this.#advanceProjectionGeneration(database)
		this.#synchronizeProjectionGeneration(database)
		this.#indexingStatus.sync(database)
		step('synced indexing status')
		return changed
	}

	// Apply persisted changes before reads, including callbacks missed while
	// Photos was unavailable. Fresh reads only check the small journals.
	syncPendingChanges(database: Database) {
		const dirty = this.#journalsDirty(database)
		if (!dirty && this.#projectionReady(database)) return
		if (this.#readonly) {
			throw Object.assign(new Error('Photos snapshot requires writer maintenance'), {code: 'PHOTOS_READ_RETRY'})
		}
		// Startup/recovery may need a full backfill. Once initialized, a pending
		// tint or one missed callback must not scan every durable content row.
		if (!this.#projectionReady(database)) {
			this.syncAll(database)
			return
		}
		this.syncChangedContents(database)
	}

	// Triggers journal every change to an input the library reads, in the same
	// transaction as the change. Index writes call this once per mutation, so a
	// batch of changed entries costs one batched refresh per account instead of
	// one refresh per item. It returns the accounts whose library was refreshed.
	// A library that needs a full rebuild is left to the next read's syncAll.
	syncChangedContents(database: Database): string[] {
		if (this.#readonly) throw new Error('Photos journals can only be applied by the writer')
		if (!this.#journalsDirty(database) || !this.#projectionReady(database)) return []
		return database
			.transaction(() => {
				const accounts = (
					this.#prepare(
						database,
						'journal-accounts',
						`SELECT account_id FROM main.photos_read_model_dirty_accounts
						UNION SELECT account_id FROM umbrel.photos_read_model_dirty_accounts
						UNION SELECT account_id FROM main.photos_read_model_dirty_contents
						UNION SELECT account_id FROM umbrel.photos_read_model_dirty_contents`,
					).all() as Array<{account_id: string}>
				).map(({account_id: accountId}) => accountId)
				for (const accountId of accounts) {
					if (
						!this.#prepare(
							database,
							'journal-account-root',
							"SELECT 1 FROM index_roots WHERE owner_id = ? AND kind IN ('home', 'trash') LIMIT 1",
						).get(accountId)
					) {
						this.#readModel.removeAccount(database, accountId)
						continue
					}
					const wholeAccount = this.#prepare(
						database,
						'journal-whole-account',
						`SELECT 1 FROM main.photos_read_model_dirty_accounts WHERE account_id = ?
						UNION ALL SELECT 1 FROM umbrel.photos_read_model_dirty_accounts WHERE account_id = ? LIMIT 1`,
					).get(accountId, accountId)
					// Content the account still has a file for needs durable state, so a
					// newly indexed file gets an import date and source like any other.
					this.#prepare(
						database,
						'journal-content-state',
						`INSERT INTO umbrel.photos_content_state(account_id, content_hash, source_id, is_favorite, imported_at)
						SELECT ?, journal.content_hash, ?, 0, ? FROM (
							SELECT content_hash FROM main.photos_read_model_dirty_contents WHERE account_id = ?
							UNION SELECT content_hash FROM umbrel.photos_read_model_dirty_contents WHERE account_id = ?
						) AS journal
						WHERE EXISTS (
							SELECT 1 FROM contents JOIN entries ON entries.content_id = contents.id
							JOIN index_roots ON index_roots.id = entries.root_id
							WHERE contents.blake3 = journal.content_hash AND index_roots.owner_id = ?
								AND index_roots.kind IN ('home', 'trash')
						)
						ON CONFLICT(account_id, content_hash) DO NOTHING`,
					).run(accountId, this.#ensureSource(database, accountId), Date.now(), accountId, accountId, accountId)
					const hashes = (
						this.#prepare(
							database,
							'journal-hashes',
							`SELECT content_hash FROM main.photos_read_model_dirty_contents WHERE account_id = ?
							UNION SELECT content_hash FROM umbrel.photos_read_model_dirty_contents WHERE account_id = ?`,
						).all(accountId, accountId) as Array<{content_hash: Buffer}>
					).map(({content_hash}) => content_hash)
					this.#refreshEffectiveTakenAt(
						database,
						accountId,
						wholeAccount || hashes.length > ACCOUNT_WIDE_REFRESH_THRESHOLD ? undefined : hashes,
						false,
					)
				}
				// What these accounts share with others, and what changed in who
				// shares what, once every library is as it should be
				const shared = this.#refreshShared(database)
				this.#advanceProjectionGeneration(database)
				return [...new Set([...accounts, ...shared])]
			})
			.immediate()
	}

	// Rewrites what accounts share with each other (see
	// PhotosReadModel.refreshShared), and resolves to the accounts it touched.
	// What an account can no longer see is no longer anyone it knows: the
	// faces it placed from it are forgotten, so they stop shaping its people.
	#refreshShared(database: Database, everything = false) {
		const accounts = this.#readModel.refreshShared(database, everything)
		const lost = database.prepare('SELECT DISTINCT account_id FROM temp.photos_shared_lost').pluck().all() as string[]
		if (lost.length > 0) {
			database
				.prepare(
					`DELETE FROM umbrel.photos_faces
					WHERE (account_id, content_hash) IN (SELECT account_id, content_hash FROM temp.photos_shared_lost)
						AND NOT EXISTS (
							SELECT 1 FROM photos_library_items AS kept INDEXED BY photos_library_items_key
							WHERE kept.account_id = photos_faces.account_id AND kept.content_hash = photos_faces.content_hash
						)`,
				)
				.run()
			for (const accountId of lost) this.#people.forget(accountId)
		}
		return accounts
	}

	#journalsDirty(database: Database) {
		return Boolean(
			this.#prepare(
				database,
				'journals-dirty',
				`SELECT 1 WHERE EXISTS (SELECT 1 FROM main.photos_read_model_dirty_accounts)
				OR EXISTS (SELECT 1 FROM main.photos_read_model_dirty_contents)
				OR EXISTS (SELECT 1 FROM umbrel.photos_read_model_dirty_accounts)
				OR EXISTS (SELECT 1 FROM umbrel.photos_read_model_dirty_contents)
				OR EXISTS (SELECT 1 FROM main.photos_read_model_dirty_shares)
				OR EXISTS (SELECT 1 FROM umbrel.photos_read_model_dirty_shares)`,
			).get(),
		)
	}

	#projectionReady(database: Database) {
		const state = this.#prepare(
			database,
			'projection-initialized',
			'SELECT initialized FROM main.photos_read_model_state WHERE id = 1',
		).get() as {initialized: number}
		return Boolean(state.initialized) && this.#projectionGenerationMatches(database)
	}

	upsertBackupSource(
		database: Database,
		accountId: string,
		sourceId: string,
		name: string,
		createdAt: number,
		platform?: string,
	) {
		const existing = database
			.prepare('SELECT account_id, type FROM umbrel.photos_sources WHERE id = ?')
			.get(sourceId) as {account_id: string; type: string} | undefined
		if (existing && (existing.account_id !== accountId || existing.type !== 'iphone')) {
			throw new Error('Photo backup source identity collision')
		}
		// Every phone is stored as 'iphone'; its platform says which (see migration v10)
		database
			.prepare(
				`INSERT INTO umbrel.photos_sources(id, account_id, type, name, platform, created_at)
				VALUES (?, ?, 'iphone', ?, ?, ?)
				ON CONFLICT(id) DO UPDATE SET name = excluded.name, platform = excluded.platform`,
			)
			.run(sourceId, accountId, name, platform ?? null, createdAt)
		return true
	}

	registerBackupResource(
		database: Database,
		accountId: string,
		sourceId: string,
		resourceKey: string,
		entryId: number,
		hash: Buffer,
		originalFilename?: string,
		sourceCreationDate?: number,
		cloud?: PhotoBackupCloudIdentity,
	) {
		this.#requireBackupSource(database, accountId, sourceId)
		const uploaded = database
			.prepare(
				`SELECT contents.blake3, entries.content_id, entries.size, entries.relative_path, index_roots.virtual_path
				FROM entries
				JOIN index_roots ON index_roots.id = entries.root_id
				LEFT JOIN contents ON contents.id = entries.content_id
				WHERE entries.id = ? AND index_roots.owner_id = ? AND index_roots.kind = 'home'
					AND entries.type = 'file' AND entries.hidden = 0`,
			)
			.get(entryId, accountId) as
			| {blake3: Buffer | null; content_id: number | null; size: number; relative_path: string; virtual_path: string}
			| undefined
		if (!uploaded) throw new Error('Uploaded Photos backup resource was not indexed')
		if (uploaded.blake3 && !uploaded.blake3.equals(hash)) throw new Error('Uploaded Photos backup hash mismatch')
		const now = Date.now()
		this.#recordBackupResource(database, accountId, sourceId, {
			resourceKey,
			hash,
			originalFilename,
			sourceCreationDate,
			cloud,
			indexed: uploaded.content_id !== null,
			now,
		})
		if (uploaded.content_id !== null) this.#refreshEffectiveTakenAt(database, accountId, [hash])
		database.prepare('UPDATE umbrel.photos_sources SET last_import_at = ? WHERE id = ?').run(now, sourceId)
		return {
			resourceKey,
			path: nodePath.posix.join(uploaded.virtual_path, uploaded.relative_path),
			bytes: Number(uploaded.size),
		}
	}

	// Record receipts for bytes this source already has under another resource key
	// (a content match on upload, or a claim by PhotoKit cloud identifier). The
	// caller has checked a location on disk; a match whose bytes have since left
	// Home is skipped.
	recordMatchedBackupResources(
		database: Database,
		accountId: string,
		sourceId: string,
		matches: Array<{
			resourceKey: string
			hash: Buffer
			originalFilename?: string
			sourceCreationDate?: number
			cloud?: PhotoBackupCloudIdentity
		}>,
	) {
		this.#requireBackupSource(database, accountId, sourceId)
		const inHome = database.prepare(
			`SELECT 1 FROM contents
			JOIN entries ON entries.content_id = contents.id
			JOIN index_roots ON index_roots.id = entries.root_id
			WHERE contents.blake3 = ? AND index_roots.owner_id = ? AND index_roots.kind = 'home'
				AND entries.type = 'file' AND entries.hidden = 0
			LIMIT 1`,
		)
		const now = Date.now()
		const recorded: string[] = []
		const hashes: Buffer[] = []
		for (const match of matches) {
			if (!inHome.get(match.hash, accountId)) continue
			this.#recordBackupResource(database, accountId, sourceId, {...match, indexed: true, now})
			recorded.push(match.resourceKey)
			hashes.push(match.hash)
		}
		if (recorded.length === 0) return recorded
		this.#refreshEffectiveTakenAt(database, accountId, uniqueBuffers(hashes))
		database.prepare('UPDATE umbrel.photos_sources SET last_import_at = ? WHERE id = ?').run(now, sourceId)
		return recorded
	}

	#requireBackupSource(database: Database, accountId: string, sourceId: string) {
		const source = database
			.prepare("SELECT 1 FROM umbrel.photos_sources WHERE id = ? AND account_id = ? AND type = 'iphone'")
			.get(sourceId, accountId)
		if (!source) throw new Error('Photo backup source was not registered')
	}

	#recordBackupResource(
		database: Database,
		accountId: string,
		sourceId: string,
		resource: {
			resourceKey: string
			hash: Buffer
			originalFilename?: string
			sourceCreationDate?: number
			cloud?: PhotoBackupCloudIdentity
			indexed: boolean
			now: number
		},
	) {
		// The client is the authority on which asset its own resource key came
		// from, so a newly reported identity replaces an older one.
		database
			.prepare(
				`INSERT INTO umbrel.photos_source_resources(
					account_id, source_id, resource_key, content_hash, original_filename,
					cloud_identifier, resource_role
				)
				VALUES (?, ?, ?, ?, ?, ?, ?)
				ON CONFLICT(account_id, source_id, resource_key)
				DO UPDATE SET
					content_hash = excluded.content_hash,
					original_filename = COALESCE(photos_source_resources.original_filename, excluded.original_filename),
					cloud_identifier = COALESCE(excluded.cloud_identifier, photos_source_resources.cloud_identifier),
					resource_role = CASE WHEN excluded.cloud_identifier IS NULL
						THEN photos_source_resources.resource_role ELSE excluded.resource_role END`,
			)
			.run(
				accountId,
				sourceId,
				resource.resourceKey,
				resource.hash,
				resource.originalFilename ?? null,
				resource.cloud?.cloudIdentifier ?? null,
				resource.cloud?.role ?? null,
			)
		if (!resource.indexed) return
		database
			.prepare(
				`INSERT INTO umbrel.photos_content_state(
					account_id, content_hash, source_id, is_favorite, imported_at, source_created_at
				)
				VALUES (?, ?, ?, 0, ?, ?)
				ON CONFLICT(account_id, content_hash) DO UPDATE SET
					source_id = CASE
						WHEN (SELECT type FROM umbrel.photos_sources WHERE id = photos_content_state.source_id) = 'umbrel'
						THEN excluded.source_id ELSE photos_content_state.source_id END,
					source_created_at = COALESCE(photos_content_state.source_created_at, excluded.source_created_at)`,
			)
			.run(accountId, resource.hash, sourceId, resource.now, resource.sourceCreationDate ?? null)
	}

	// One row per currently indexed Home location of each receipt's bytes, in
	// location order, or a single row without a location. Any one of them that
	// is still the indexed revision on disk satisfies the receipt, wherever it is.
	confirmedBackupResources(database: Database, accountId: string, sourceId: string, resourceKeys: string[]) {
		if (resourceKeys.length === 0) return []
		const placeholders = resourceKeys.map(() => '?').join(', ')
		return (
			database
				.prepare(
					`WITH candidates AS (
						SELECT resource.resource_key, entries.device, entries.inode, entries.size,
							entries.modified_ns, entries.ctime_ns, entries.relative_path, index_roots.virtual_path,
							ROW_NUMBER() OVER (
								PARTITION BY resource.resource_key
								ORDER BY index_roots.virtual_path, entries.relative_path
							) AS location_rank
						FROM umbrel.photos_source_resources AS resource
						JOIN contents ON contents.blake3 = resource.content_hash
						JOIN entries ON entries.content_id = contents.id
						JOIN index_roots ON index_roots.id = entries.root_id
						WHERE resource.account_id = ? AND resource.source_id = ?
							AND resource.resource_key IN (${placeholders})
							AND index_roots.owner_id = resource.account_id AND index_roots.kind = 'home'
							AND entries.type = 'file' AND entries.hidden = 0
					) SELECT resource.resource_key, resource.content_hash,
						candidates.device, candidates.inode, candidates.size,
						candidates.modified_ns, candidates.ctime_ns,
						candidates.relative_path, candidates.virtual_path
					FROM umbrel.photos_source_resources AS resource
					LEFT JOIN candidates ON candidates.resource_key = resource.resource_key
					WHERE resource.account_id = ? AND resource.source_id = ?
						AND resource.resource_key IN (${placeholders})
					ORDER BY resource.resource_key, candidates.location_rank`,
				)
				.all(accountId, sourceId, ...resourceKeys, accountId, sourceId, ...resourceKeys) as Array<{
				resource_key: string
				content_hash: Buffer
				device: string | null
				inode: string | null
				size: number | null
				modified_ns: string | null
				ctime_ns: string | null
				relative_path: string | null
				virtual_path: string | null
			}>
		).map((row) => ({
			resourceKey: row.resource_key,
			contentHash: row.content_hash,
			...(row.virtual_path === null ||
			row.relative_path === null ||
			row.device === null ||
			row.inode === null ||
			row.size === null ||
			row.modified_ns === null ||
			row.ctime_ns === null
				? {}
				: {
						path: nodePath.posix.join(row.virtual_path, row.relative_path),
						bytes: Number(row.size),
						revision: {
							device: row.device,
							inode: row.inode,
							size: Number(row.size),
							modifiedNs: row.modified_ns,
							ctimeNs: row.ctime_ns,
						},
					}),
		}))
	}

	// Home locations of bytes this source already has under another resource
	// key, which an upload of the same bytes is recorded against instead of
	// storing a second copy. Only bytes this source received count, never ones
	// only another source has. As for any receipt, any Home copy of them does.
	backupSourceContentLocations(database: Database, accountId: string, sourceId: string, hash: Buffer) {
		const received = database
			.prepare(
				`SELECT 1 FROM umbrel.photos_source_resources
				WHERE account_id = ? AND content_hash = ? AND source_id = ?
				LIMIT 1`,
			)
			.get(accountId, hash, sourceId)
		return received ? this.#backupLocations(database, '', accountId, hash) : []
	}

	// The bytes this source's receipts recorded for each cloud identifier and
	// role, with their Home locations. A cloud identifier names an asset, not
	// a version of it: an asset recorded with more than one hash (edited after a
	// backup, for example) is left out, so its resource is uploaded and compared
	// by content instead of guessed.
	backupCloudIdentityMatches(
		database: Database,
		accountId: string,
		sourceId: string,
		identities: PhotoBackupCloudIdentity[],
	) {
		// Without table statistics SQLite would scan the source's whole
		// primary-key range for every identity instead of using the index
		const recorded = database.prepare(
			`SELECT DISTINCT resource.content_hash, resource.original_filename
			FROM umbrel.photos_source_resources AS resource
				INDEXED BY photos_source_resources_by_cloud_identifier
			WHERE resource.account_id = ? AND resource.cloud_identifier = ? AND resource.resource_role = ?
				AND resource.source_id = ?
			ORDER BY resource.original_filename IS NULL`,
		)
		const matches: Array<
			PhotoBackupCloudIdentity & {contentHash: Buffer; originalFilename?: string; locations: PhotoBackupLocation[]}
		> = []
		for (const identity of identities) {
			const rows = recorded.all(accountId, identity.cloudIdentifier, identity.role, sourceId) as Array<{
				content_hash: Buffer
				original_filename: string | null
			}>
			if (uniqueBuffers(rows.map(({content_hash}) => content_hash)).length !== 1) continue
			const [{content_hash: contentHash, original_filename: originalFilename}] = rows as [(typeof rows)[number]]
			matches.push({
				...identity,
				contentHash,
				...(originalFilename === null ? {} : {originalFilename}),
				locations: this.#backupLocations(database, '', accountId, contentHash),
			})
		}
		return matches
	}

	// Name the PhotoKit asset behind receipts a source already holds, so a phone
	// restored from this one, continuing its source, can claim them.
	attachBackupCloudIdentities(
		database: Database,
		accountId: string,
		sourceId: string,
		resources: Array<PhotoBackupCloudIdentity & {resourceKey: string}>,
	) {
		const attach = database.prepare(
			`UPDATE umbrel.photos_source_resources SET cloud_identifier = ?, resource_role = ?
			WHERE account_id = ? AND source_id = ? AND resource_key = ?
				AND (cloud_identifier IS NOT ? OR resource_role IS NOT ?)`,
		)
		const update = database.transaction(() => {
			let changes = 0
			for (const {resourceKey, cloudIdentifier, role} of resources) {
				changes += attach.run(cloudIdentifier, role, accountId, sourceId, resourceKey, cloudIdentifier, role).changes
			}
			return changes
		})
		return update.immediate()
	}

	#backupLocations(database: Database, condition: string, accountId: string, hash: Buffer): PhotoBackupLocation[] {
		return (
			database
				.prepare(
					`SELECT index_roots.virtual_path, entries.relative_path, entries.device, entries.inode, entries.size,
						entries.modified_ns, entries.ctime_ns
					FROM contents
					JOIN entries ON entries.content_id = contents.id
					JOIN index_roots ON index_roots.id = entries.root_id
					WHERE contents.blake3 = ? AND index_roots.owner_id = ? AND index_roots.kind = 'home'
						AND entries.type = 'file' AND entries.hidden = 0
						AND entries.device IS NOT NULL AND entries.inode IS NOT NULL
						AND entries.modified_ns IS NOT NULL AND entries.ctime_ns IS NOT NULL
						${condition}
					ORDER BY index_roots.virtual_path, entries.relative_path`,
				)
				.all(hash, accountId) as Array<{
				virtual_path: string
				relative_path: string
				device: string
				inode: string
				size: number
				modified_ns: string
				ctime_ns: string
			}>
		).map((row) => ({
			path: nodePath.posix.join(row.virtual_path, row.relative_path),
			bytes: Number(row.size),
			revision: {
				device: row.device,
				inode: row.inode,
				size: Number(row.size),
				modifiedNs: row.modified_ns,
				ctimeNs: row.ctime_ns,
			},
		}))
	}

	unresolvedBackupResourceHashes(database: Database, accountId: string, sourceId: string) {
		return (
			database
				.prepare(
					`SELECT DISTINCT resource.content_hash
					FROM umbrel.photos_source_resources AS resource
					WHERE resource.account_id = ? AND resource.source_id = ?
						AND NOT EXISTS (
							SELECT 1 FROM contents
							JOIN entries ON entries.content_id = contents.id
							JOIN index_roots ON index_roots.id = entries.root_id
							WHERE contents.blake3 = resource.content_hash
								AND index_roots.owner_id = resource.account_id AND index_roots.kind = 'home'
								AND entries.type = 'file' AND entries.hidden = 0
						)`,
				)
				.all(accountId, sourceId) as Array<{content_hash: Buffer}>
		).map(({content_hash}) => content_hash)
	}

	sourceRemovalFiles(database: Database, accountId: string, sourceId: string) {
		return (
			database
				.prepare(
					`WITH ${SOURCE_EXCLUSIVE_RESOURCES_CTE}
					SELECT lower(hex(contents.blake3)) AS id, index_roots.virtual_path,
						entries.relative_path, entries.inode, entries.size,
						entries.modified_ns, entries.ctime_ns
					FROM exclusive_resources
					JOIN contents ON contents.blake3 = exclusive_resources.content_hash
					JOIN entries ON entries.content_id = contents.id
					JOIN index_roots ON index_roots.id = entries.root_id
					WHERE index_roots.owner_id = ? AND index_roots.kind = 'home'
						AND entries.type = 'file' AND entries.hidden = 0
					ORDER BY index_roots.virtual_path, entries.relative_path`,
				)
				.all(accountId, sourceId, accountId) as Array<{
				id: string
				virtual_path: string
				relative_path: string
				inode: string
				size: number
				modified_ns: string
				ctime_ns: string
			}>
		).map((row) => ({
			id: row.id,
			path: joinVirtualPath(row.virtual_path, row.relative_path),
			revision: {
				inode: row.inode,
				size: Number(row.size),
				modifiedNs: row.modified_ns,
				ctimeNs: row.ctime_ns,
			},
		}))
	}

	// What removing a source asks about: how many Photos items it has, and how
	// many of them removing it with its items moves to Trash, counted as the
	// library counts a source's items. Hidden ones too, unlike the source's
	// stats: they go to Trash with the rest.
	sourceRemovalItemCount(database: Database, accountId: string, sourceId: string) {
		this.syncPendingChanges(database)
		const {items, trashed} = database
			.prepare(
				`${PHOTO_LIBRARY_CTE}, ${SOURCE_EXCLUSIVE_RESOURCES_CTE}
				SELECT (
					SELECT COUNT(*) FROM logical_items AS item
					WHERE item.root_kind = 'home' AND item.content_hash IN (
						SELECT content_hash FROM authorized_locations WHERE source_id = ?
					)
				) AS items, (
					SELECT COUNT(*) FROM logical_items AS item
					WHERE item.root_kind = 'home' AND item.kind IN ('photo', 'video')
						AND item.content_hash IN (SELECT content_hash FROM exclusive_resources)
				) AS trashed`,
			)
			.get(accountId, accountId, sourceId, sourceId) as {items: number; trashed: number}
		return {items: Number(items), trashed: Number(trashed)}
	}

	attachContentHash(database: Database, entryId: number, hash: Buffer) {
		const root = database
			.prepare(
				`SELECT index_roots.owner_id, index_roots.kind FROM entries
				JOIN index_roots ON index_roots.id = entries.root_id
				WHERE entries.id = ?`,
			)
			.get(entryId) as {owner_id: string; kind: string} | undefined
		if (!root || !isPhotoRootKind(root.kind)) return false
		const changed = this.#ensureContentState(database, root.owner_id, hash)
		this.#refreshEffectiveTakenAt(database, root.owner_id, [hash])
		return changed
	}

	refreshContentEffectiveTakenAt(database: Database, contentId: number) {
		const content = database.prepare('SELECT blake3 FROM contents WHERE id = ?').get(contentId) as
			| {blake3: Buffer}
			| undefined
		if (!content) return []
		const accountIds = this.accountIdsForContent(database, contentId)
		for (const accountId of accountIds) this.#refreshEffectiveTakenAt(database, accountId, [content.blake3])
		return accountIds
	}

	accountIdsForContent(database: Database, contentId: number) {
		return (
			database
				.prepare(
					`SELECT DISTINCT index_roots.owner_id FROM entries
					JOIN index_roots ON index_roots.id = entries.root_id
					WHERE entries.content_id = ? AND index_roots.kind IN ('home', 'trash')`,
				)
				.all(contentId) as Array<{owner_id: string}>
		).map(({owner_id}) => owner_id)
	}

	accountIdsForEntry(database: Database, entryId: number) {
		return (
			database
				.prepare(
					`SELECT DISTINCT index_roots.owner_id FROM entries
					JOIN index_roots ON index_roots.id = entries.root_id
					WHERE entries.id = ? AND index_roots.kind IN ('home', 'trash')`,
				)
				.all(entryId) as Array<{owner_id: string}>
		).map(({owner_id}) => owner_id)
	}

	registerUpload(database: Database, accountId: string, entryId: number, albumId?: string) {
		if (albumId && !this.#albumOwner(database, accountId, albumId)) throw new Error('[photos-album-not-found]')
		const uploaded = database
			.prepare(
				`SELECT contents.blake3 FROM entries
				JOIN index_roots ON index_roots.id = entries.root_id
				JOIN contents ON contents.id = entries.content_id
				WHERE entries.id = ? AND index_roots.owner_id = ? AND index_roots.kind = 'home'
					AND entries.type = 'file' AND entries.hidden = 0`,
			)
			.get(entryId, accountId) as {blake3: Buffer} | undefined
		if (!uploaded) throw new Error('Uploaded Photos item was not indexed')
		if (this.#ensureContentState(database, accountId, uploaded.blake3)) {
			this.#refreshEffectiveTakenAt(database, accountId, [uploaded.blake3])
		}
		if (albumId) this.#addAlbumHash(database, accountId, albumId, uploaded.blake3)
		const id = hashToId(uploaded.blake3)
		return {status: 'imported' as const, itemId: id, uploadedItemId: id}
	}

	prepareUpload(database: Database, accountId: string, hash: Buffer, albumId?: string) {
		if (albumId && !this.#albumOwner(database, accountId, albumId)) throw new Error('[photos-album-not-found]')
		this.#ensureSource(database, accountId)
		const duplicate = database
			.prepare(
				`SELECT 1 FROM index_roots
				JOIN entries ON entries.root_id = index_roots.id
				JOIN contents ON contents.id = entries.content_id
				JOIN umbrel.photos_sources AS photos_source ON photos_source.account_id = index_roots.owner_id
					AND photos_source.type = 'umbrel'
				LEFT JOIN umbrel.photos_content_state ON umbrel.photos_content_state.account_id = index_roots.owner_id
					AND umbrel.photos_content_state.content_hash = contents.blake3
				WHERE index_roots.owner_id = ? AND index_roots.kind = 'home' AND contents.blake3 = ?
					AND entries.type = 'file' AND entries.hidden = 0
					AND ${sourceScopeSql('photos_source')}
				LIMIT 1`,
			)
			.get(accountId, hash)
		if (!duplicate) return {status: 'new' as const}
		if (this.#ensureContentState(database, accountId, hash)) {
			this.#refreshEffectiveTakenAt(database, accountId, [hash])
		}
		if (albumId) this.#addAlbumHash(database, accountId, albumId, hash)
		return {status: 'duplicate' as const, itemId: hashToId(hash)}
	}

	// Cheap candidate lookups avoid scanning the library for sparse compound
	// filters. Final predicates still apply the requested account, source and
	// album constraints to the stored logical items.
	#filterCandidates(database: Database, accountId: string, filter: PhotoFilter) {
		const queries: Query[] = []
		if (filter.favorite === true)
			queries.push({
				sql: 'SELECT content_hash FROM photos_library_items WHERE account_id = ? AND root_kind = ? AND is_favorite = 1',
				parameters: [accountId, filter.deleted ? 'trash' : 'home'],
			})
		if (filter.albumIds?.length)
			queries.push({
				sql: `SELECT DISTINCT membership.content_hash FROM umbrel.photos_album_items AS membership
				JOIN umbrel.photos_albums AS album ON album.id = membership.album_id
				WHERE ${inAlbum('album')} AND album.id IN (${filter.albumIds.map(() => '?').join(', ')})`,
				parameters: [accountId, accountId, ...filter.albumIds],
			})
		if (filter.deleted)
			queries.push({
				sql: "SELECT content_hash FROM photos_library_items WHERE account_id = ? AND root_kind = 'trash'",
				parameters: [accountId],
			})
		if (filter.dates?.length)
			queries.push({
				sql: `SELECT content_hash FROM photos_library_items WHERE account_id = ? AND root_kind = ?
				AND (${filter.dates.map(() => '(logical_taken_at >= ? AND logical_taken_at < ?)').join(' OR ')})`,
				parameters: [accountId, filter.deleted ? 'trash' : 'home', ...filter.dates.flatMap(({from, to}) => [from, to])],
			})
		if (filter.bounds) {
			const bounds = boundsQuery(filter.bounds)
			// In the table's own order, as PHOTO_LIBRARY_SCAN_CTE is
			queries.push({
				sql: `SELECT item.content_hash FROM photos_library_items AS item NOT INDEXED
				JOIN media_metadata AS place ON place.content_id = item.content_id
				WHERE item.account_id = ? AND item.root_kind = ? AND ${bounds.sql}`,
				parameters: [accountId, filter.deleted ? 'trash' : 'home', ...bounds.parameters],
			})
		}

		for (const term of searchTerms(filter.query)) {
			if (Array.from(term).length < 3) continue
			const expression = ftsTrigramExpression(term)
			queries.push({
				sql: `SELECT contents.blake3 AS content_hash FROM entry_names_fts
					JOIN entries ON entries.id = entry_names_fts.rowid JOIN contents ON contents.id = entries.content_id
					WHERE entry_names_fts MATCH ?
					UNION SELECT contents.blake3 AS content_hash FROM media_metadata_fts
					JOIN contents ON contents.id = media_metadata_fts.rowid WHERE media_metadata_fts MATCH ?`,
				parameters: [expression, expression],
			})
		}
		for (const query of queries) {
			const rows = database.prepare(`${query.sql} LIMIT 1001`).all(...query.parameters) as Array<{content_hash: Buffer}>
			if (rows.length <= 1000) return rows.map(({content_hash}) => content_hash)
		}
		return undefined
	}

	listItems(database: Database, accountId: string, filter: PhotoFilter, cursor: string | undefined, limit: number) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const decoded = cursor ? decodeCursor(cursor) : undefined
		const where = filterQuery(filter)
		const simple = isSimpleFilter(filter)
		// Small sources can contain old items scattered across the timeline.
		// Read their bounded membership first, then look up and sort only those
		// hashes. Compound filters retain their existing candidate selection.
		const sourceOnly = Boolean(
			filter.sourceIds?.length &&
				!filter.kind &&
				!filter.subKind &&
				filter.favorite === undefined &&
				!filter.albumIds?.length &&
				!filter.personIds?.length &&
				!filter.dates?.length &&
				!filter.query,
		)
		const sourceRows = sourceOnly
			? (database
					.prepare(
						`SELECT DISTINCT content_hash FROM photos_library_locations
						WHERE account_id = ? AND source_id IN (${filter.sourceIds!.map(() => '?').join(', ')})
							AND root_kind = ? LIMIT 1001`,
					)
					.all(accountId, ...filter.sourceIds!, filter.deleted ? 'trash' : 'home') as Array<{content_hash: Buffer}>)
			: undefined
		const sourceCandidates =
			sourceRows && sourceRows.length <= 1000 ? sourceRows.map(({content_hash}) => content_hash) : undefined
		const candidates = sourceCandidates ?? (simple ? undefined : this.#filterCandidates(database, accountId, filter))
		if (candidates?.length === 0) return {items: [], ...(cursor ? {} : {total: 0})}
		const target = candidates ? targetedHashes(candidates) : undefined
		if (target) where.sql += ' AND content_hash IN (SELECT content_hash FROM requested_hashes)'
		const parameters = [...(target?.parameters ?? []), accountId, ...where.parameters]
		const from = simple ? 'photos_library_items WHERE account_id = ? AND' : 'logical_items WHERE'
		// A bounded set of candidates is looked up by hash and sorted. Unprompted,
		// the planner walks the whole timeline in search of them.
		const cte = simple
			? ''
			: photoLibraryCte(target?.capacity ?? 0, false, target ? 'INDEXED BY photos_library_items_key' : '')
		// A stretch of map with no candidates is scanned (see
		// PHOTO_LIBRARY_SCAN_CTE) for its count and first page. Walking the
		// timeline from the newest item, an area of old photos is found last;
		// a later page starts from its cursor, so its walk stays short.
		const scanCte = filter.bounds && !target ? PHOTO_LIBRARY_SCAN_CTE : cte
		// Count with the covering index, then hydrate only the requested page.
		// A window count would fetch every matching wide row before LIMIT.
		const total = cursor
			? undefined
			: (
					database.prepare(`${scanCte} SELECT COUNT(*) AS total FROM ${from} ${where.sql}`).get(...parameters) as {
						total: number
					}
				).total

		if (decoded) {
			where.sql += ' AND (logical_taken_at < ? OR (logical_taken_at = ? AND id > ?))'
			parameters.push(decoded.takenAt, decoded.takenAt, decoded.id)
		}
		const rows = database
			.prepare(
				`${decoded ? cte : scanCte} ${ITEM_SELECT} FROM ${from} ${where.sql}
			ORDER BY logical_taken_at DESC, id LIMIT ?`,
			)
			.all(...parameters, limit + 1) as ItemRow[]

		const page = rows.slice(0, limit)
		const last = page.at(-1)
		return {
			items: page.map(item),
			...(total === undefined ? {} : {total}),
			...(rows.length > limit && last ? {nextCursor: encodeCursor(Number(last.taken_at), last.id)} : {}),
		}
	}

	// Search (see ../search/hits.ts), in a reader thread: what the models have
	// read so far, what they found in one file, or the files of the one asking
	// that match what was typed. In Photos that is the photos and videos of the
	// view being searched: the ones whose names match first, as the listing
	// finds them, then the ones found by what is in them. Elsewhere it is every
	// file in their home that was found by what is in it, and names are for
	// Files' own search to find.
	search<R extends SearchRead>(database: Database, accountId: string, request: R): SearchReadResult[R['type']]
	search(database: Database, accountId: string, request: SearchRead): SearchReadResult[SearchRead['type']] {
		// How far along the work is, on the files of the one asking: what another
		// account has is not theirs to count. Content is worked on once whoever
		// has it, and counts for everyone who does. On a device with one account
		// that is all the work there is, and it is not gone through file by file.
		//
		// With more accounts, each piece of work looks for a file of theirs that
		// has its content, by the index of files by content. Listing the content
		// of every file they have first, to count the work against, reads the
		// whole of their library: over a second for 50,000 files.
		const alone = (database.prepare('SELECT COUNT(DISTINCT owner_id) FROM index_roots').pluck().get() as number) < 2
		const mine = (table: string) =>
			alone
				? {sql: '', parameters: []}
				: {
						sql: `WHERE EXISTS (
							SELECT 1 FROM entries JOIN index_roots ON index_roots.id = entries.root_id
							WHERE entries.content_id = ${table}.content_id AND index_roots.owner_id = ?
						)`,
						parameters: [accountId],
					}
		if (request.type === 'status') {
			if (!alone) {
				const {sql, parameters} = mine('model_work')
				return database
					.prepare(`SELECT COUNT(*) AS total, COALESCE(SUM(state != 'pending'), 0) AS completed FROM model_work ${sql}`)
					.get(...parameters) as SearchReadResult['status']
			}
			// What is still to do is counted from its own index
			return database
				.prepare(
					`SELECT COUNT(*) AS total, COUNT(*) - (
						SELECT COUNT(*) FROM model_work INDEXED BY model_work_pending WHERE state = 'pending'
					) AS completed FROM model_work`,
				)
				.get() as SearchReadResult['status']
		}
		// How far along each kind of work is: what is not waiting to be done, or
		// done again, of all there is
		if (request.type === 'progress') {
			const count = (table: string) => {
				const {sql, parameters} = mine(table)
				return database
					.prepare(
						`SELECT ${table === 'model_work' ? 'model' : "'previews'"} AS kind, COUNT(*) AS total,
						SUM(state != 'pending') AS completed FROM ${table} ${sql} GROUP BY 1`,
					)
					.all(...parameters) as Array<{kind: IndexingKind; total: number; completed: number}>
			}
			const counted = new Map([...count('thumbnail_variants'), ...count('model_work')].map((row) => [row.kind, row]))
			return Object.fromEntries(
				INDEXING_KINDS.map((kind) => {
					const {total = 0, completed = 0} = counted.get(kind) ?? {}
					return [kind, {completed, total}]
				}),
			) as SearchReadResult['progress']
		}
		// Which place a text names is for the index to say, of the places here
		if (request.type === 'place') return undefined
		// Everyone the account has named and not hidden who is in what is
		// searched: in the library, or with `hidden` in Hidden. A name that is
		// only in Hidden means nothing to a search of the library, which would
		// otherwise say that it is someone's.
		if (request.type === 'people') {
			this.#ensureSource(database, accountId)
			this.syncPendingChanges(database)
			return database
				.prepare(
					request.hidden
						? `SELECT id, name FROM umbrel.photos_people
							WHERE account_id = ? AND name IS NOT NULL AND name != '' AND (is_hidden = 0 OR hides_photos = 1)
								AND id IN (
									SELECT assigned.person_id FROM photos_library_items AS item
									CROSS JOIN umbrel.photos_faces AS assigned ON assigned.account_id = item.account_id
										AND assigned.content_hash = item.content_hash
									WHERE item.account_id = ? AND item.root_kind = 'home' AND item.is_hidden = 1
								)`
						: `SELECT id, name FROM umbrel.photos_people AS person
							WHERE account_id = ? AND name IS NOT NULL AND name != '' AND is_hidden = 0
								AND EXISTS (
									SELECT 1 FROM umbrel.photos_faces AS assigned
									CROSS JOIN photos_library_items AS item ON item.account_id = assigned.account_id
										AND item.content_hash = assigned.content_hash AND item.root_kind = 'home' AND item.is_hidden = 0
									WHERE assigned.person_id = person.id
								)`,
				)
				.all(...(request.hidden ? [accountId, accountId] : [accountId])) as Array<{id: string; name: string}>
		}
		// Every place something in the account's library was taken in. Read
		// from the library's own rows, so it takes as long as the account has
		// photos, whatever anyone else has (the index keeps what it says for a
		// while: see FileIndexEngine#photosSearch).
		if (request.type === 'places') {
			this.#ensureSource(database, accountId)
			this.syncPendingChanges(database)
			return database
				.prepare(
					`SELECT DISTINCT place.place_city AS city, place.place_region AS region, place.place_country AS country
					FROM photos_library_items AS item
					JOIN media_metadata AS place ON place.content_id = item.content_id
					WHERE item.account_id = ? AND item.is_hidden = ? AND place.place_country IS NOT NULL`,
				)
				.all(accountId, Number(request.hidden === true))
				.map(
					(place) => Object.fromEntries(Object.entries(place as Place).filter(([, value]) => value !== null)) as Place,
				)
		}
		// Where the models do not run there is nothing they made of the library
		// to look in. A search still finds things by their names, and by when
		// and where they were taken.
		const read = facesAvailable(database)
		if (request.type === 'insights') {
			if (!read) return {}
			const hash = 'photoId' in request ? idToHash(request.photoId) : this.#hashAt(database, accountId, request.path)
			// A file of theirs, or a photo someone shares with them
			const mine =
				hash &&
				database
					.prepare(
						`SELECT 1 FROM contents JOIN entries ON entries.content_id = contents.id
						JOIN index_roots ON index_roots.id = entries.root_id
						WHERE contents.blake3 = ? AND index_roots.owner_id = ?
						UNION ALL SELECT 1 FROM photos_library_items INDEXED BY photos_library_items_key
						WHERE account_id = ? AND content_hash = ? AND shared_owner_id IS NOT NULL LIMIT 1`,
					)
					.get(hash, accountId, accountId, hash)
			if (!mine) return {}
			const where = database
				.prepare(
					`SELECT place_city AS city, place_region AS region, place_country AS country FROM media_metadata
					JOIN contents ON contents.id = media_metadata.content_id
					WHERE contents.blake3 = ? AND place_country IS NOT NULL`,
				)
				.get(hash) as {city: number | null; region: string | null; country: string} | undefined
			return {
				...contentInsights(database, hash),
				...(where
					? {
							where: {
								country: where.country,
								...(where.region && {region: where.region}),
								...(where.city && {city: where.city}),
							},
						}
					: {}),
			}
		}
		// A view of Photos that is not the whole library is searched for what
		// is like what was typed only among what it holds: an album's photos
		// are all compared, however large the library around them. So is
		// Hidden, or the library's closest matches would crowd out its own.
		let only: Buffer[] | undefined
		if (request.scope === 'photos' && request.embedding) {
			const view = {...request.filter, ...(request.placeIds?.length ? {placeIds: request.placeIds} : {})}
			if (view.hidden || !isSimpleFilter({...view, query: undefined})) {
				this.#ensureSource(database, accountId)
				this.syncPendingChanges(database)
				const held = filterQuery({...view, query: undefined})
				only = database
					.prepare(`${PHOTO_LIBRARY_CTE} SELECT DISTINCT content_hash FROM logical_items WHERE (${held.sql})`)
					.pluck()
					.all(accountId, ...held.parameters) as Buffer[]
			}
		}
		const hits = read
			? contentHits(database, accountId, request.text, request.embedding, request.sounded, only)
			: (new Map() as ReturnType<typeof contentHits>)
		// What was taken in the places the search is narrowed to
		const places = request.placeIds?.length ? placesQuery(request.placeIds) : undefined
		if (request.scope !== 'photos') {
			const file = `SELECT lower(hex(contents.blake3)) AS hash, index_roots.virtual_path, entries.relative_path`
			const mine = `index_roots.owner_id = ? AND index_roots.kind = 'home' AND entries.hidden = 0`
			const files = (
				places && !request.text
					? // With nothing typed, everything that was taken there, the latest first
						database
							.prepare(
								`${file} FROM media_metadata AS place JOIN contents ON contents.id = place.content_id
								JOIN entries ON entries.content_id = contents.id JOIN index_roots ON index_roots.id = entries.root_id
								WHERE ${places.sql} AND ${mine} ORDER BY place.taken_at DESC LIMIT ?`,
							)
							.all(...places.parameters, accountId, request.limit)
					: database
							.prepare(
								`${file} FROM contents JOIN entries ON entries.content_id = contents.id
								JOIN index_roots ON index_roots.id = entries.root_id
								WHERE contents.blake3 IN (SELECT unhex(value) FROM json_each(?)) AND ${mine}
								${places ? `AND contents.id IN (SELECT content_id FROM media_metadata AS place WHERE ${places.sql})` : ''}`,
							)
							.all(JSON.stringify([...hits.keys()]), accountId, ...(places?.parameters ?? []))
			) as Array<{hash: string; virtual_path: string; relative_path: string}>
			const found = JSON.stringify(files.map(({hash}) => hash))
			let photos = new Map<string, PhotoItem>()
			if (request.scope === 'everything') {
				this.#ensureSource(database, accountId)
				this.syncPendingChanges(database)
				const items = database
					.prepare(
						`${PHOTO_LIBRARY_BY_HASH_CTE} ${ITEM_SELECT} FROM logical_items
						WHERE content_hash IN (SELECT unhex(value) FROM json_each(?)) AND root_kind = 'home'
							AND is_hidden = 0`,
					)
					.all(accountId, found) as ItemRow[]
				photos = new Map(items.map((row) => [row.id, item(row)]))
			}
			const located = files.map(({hash, virtual_path, relative_path}) => ({
				path: joinVirtualPath(virtual_path, relative_path),
				hit: hits.get(hash),
				photo: photos.get(hash),
			}))
			const ranked = request.text
				? rankHits(located.flatMap((file) => (file.hit ? [{...file, hit: file.hit, strength: file.hit.strength}] : [])))
				: located
			return ranked.slice(0, request.limit)
		}
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const filter = {...request.filter, ...(request.placeIds?.length ? {placeIds: request.placeIds} : {})}
		// A name is looked up by the words of three characters or more: the
		// index of names holds nothing shorter, and a shorter word is found only
		// by reading every name in the library. With none that long, what was
		// typed is found by what is in the photos alone.
		const terms = searchTerms(request.text)
		const words = terms.filter((term) => Array.from(term).length >= 3)
		const named =
			terms.length && !words.length
				? {items: []}
				: this.listItems(database, accountId, {...filter, query: words.join(' ')}, undefined, request.limit)
		const where = filterQuery({...filter, query: undefined})
		const rows = database
			.prepare(
				`${PHOTO_LIBRARY_BY_HASH_CTE} ${ITEM_SELECT}, root_virtual_path, relative_path, name, size, modified_ms
				FROM logical_items
				WHERE content_hash IN (SELECT unhex(value) FROM json_each(?)) AND (${where.sql})`,
			)
			.all(
				accountId,
				JSON.stringify([...new Set([...hits.keys(), ...named.items.map(({id}) => id)])]),
				...where.parameters,
			) as Array<
			ItemRow & {
				root_virtual_path: string | null
				relative_path: string | null
				name: string
				size: number
				modified_ms: number
			}
		>
		// What someone else shares is no file of the one asking: it is found
		// as the photo it is, by a name that is no path (see SearchFound)
		const located = new Map(
			rows.map(({root_virtual_path, relative_path, name, size, modified_ms, ...row}) => [
				row.id,
				root_virtual_path === null || relative_path === null
					? {
							path: `${SHARED_PHOTO_PATH_PREFIX}${row.id}`,
							photo: item(row),
							shared: {name, size: Number(size), modified: Number(modified_ms)},
						}
					: {path: joinVirtualPath(root_virtual_path, relative_path), photo: item(row)},
			]),
		)
		// What Photos finds by its name, or by what its camera wrote about it,
		// and what is found by what is in it: one list, by how sure each is
		// (see ../search/hits.ts). A photo's own name and what is in it are
		// reasons that add up.
		const names = new Set(named.items.map(({id}) => id))
		const found = [...names, ...[...hits.keys()].filter((hash) => !names.has(hash))].flatMap((id) => {
			const where = located.get(id)
			if (!where) return []
			const hit = hits.get(id)
			const called = where.shared?.name ?? nodePath.basename(where.path)
			const name = names.has(id) ? nameStrength(request.text, called) || NOTED : 0
			const strength = 1 - (1 - name) * (1 - (hit?.strength ?? 0))
			return [{...where, ...(hit && hit.strength >= name ? {hit} : {}), strength}]
		})
		// With nothing typed they stay in the order Photos lists them
		return (request.text ? found.sort((first, second) => second.strength - first.strength) : found).slice(
			0,
			request.limit,
		)
	}

	// The hash of the content of the file at a virtual path, in a root of the account's
	#hashAt(database: Database, accountId: string, path: string) {
		const roots = database
			.prepare('SELECT id, virtual_path FROM index_roots WHERE owner_id = ?')
			.all(accountId) as Array<{id: number; virtual_path: string}>
		const root = roots
			.filter(({virtual_path}) => path.startsWith(`${virtual_path}/`))
			.sort((first, second) => second.virtual_path.length - first.virtual_path.length)[0]
		if (!root) return
		return database
			.prepare(
				`SELECT contents.blake3 FROM entries JOIN contents ON contents.id = entries.content_id
				WHERE entries.root_id = ? AND entries.relative_path = ?`,
			)
			.pluck()
			.get(root.id, path.slice(root.virtual_path.length + 1)) as Buffer | undefined
	}

	// Every item a filter selects that knows where it was taken, newest first,
	// packed for the map (see MAP_POINT_BYTES) — the map clusters all of them
	// itself, so a whole library has to fit on the wire — after a count of the
	// ones that don't, so the map can say what it isn't showing.
	mapPoints(database: Database, accountId: string, filter: PhotoFilter) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const where = filterQuery(filter)
		const candidates = this.#filterCandidates(database, accountId, filter)
		if (candidates?.length === 0) return new Uint8Array(MAP_POINTS_HEADER_BYTES)
		const target = candidates ? targetedHashes(candidates) : undefined
		if (target) where.sql += ' AND content_hash IN (SELECT content_hash FROM requested_hashes)'
		// A few candidates are looked up by hash; anything more is most of the
		// library, read in the table's own order (see PHOTO_LIBRARY_SCAN_CTE)
		const access = target ? 'INDEXED BY photos_library_items_key' : 'NOT INDEXED'
		// Packed a row at a time: a whole library of rows held at once is ~10× the
		// size of what is sent
		const rows = database
			.prepare(
				`${photoLibraryCte(target?.capacity ?? 0, false, access)}
				SELECT item.content_hash, place.latitude, place.longitude, item.logical_taken_at,
					item.is_favorite, item.kind, item.logical_sub_kind, item.tint
				FROM (SELECT content_hash, content_id, id, logical_taken_at, is_favorite, kind, logical_sub_kind, tint
					FROM logical_items WHERE ${where.sql}) AS item
				LEFT JOIN media_metadata AS place ON place.content_id = item.content_id
				ORDER BY item.logical_taken_at DESC, item.id`,
			)
			.raw()
			.iterate(...(target?.parameters ?? []), accountId, ...where.parameters) as Iterable<MapPointRow>
		let points = new Uint8Array(MAP_POINTS_HEADER_BYTES + 1024 * MAP_POINT_BYTES)
		let view = new DataView(points.buffer)
		let offset = MAP_POINTS_HEADER_BYTES
		let unlocated = 0
		for (const [hash, latitude, longitude, takenAt, favorite, kind, subKind, tint] of rows) {
			if (latitude === null || longitude === null) {
				unlocated++
				continue
			}
			if (offset + MAP_POINT_BYTES > points.length) {
				const grown = new Uint8Array(points.length * 2)
				grown.set(points)
				points = grown
				view = new DataView(points.buffer)
			}
			points.set(hash, offset)
			view.setFloat32(offset + 32, latitude, true)
			view.setFloat32(offset + 36, longitude, true)
			view.setFloat64(offset + 40, Number(takenAt), true)
			view.setUint8(
				offset + 48,
				(favorite ? MAP_POINT_FLAGS.favorite : 0) |
					(kind === 'video' ? MAP_POINT_FLAGS.video : 0) |
					(subKind ? MAP_POINT_FLAGS[subKind] : 0) |
					(tint === null ? 0 : MAP_POINT_FLAGS.tint),
			)
			if (tint !== null) {
				view.setUint8(offset + 49, (Number(tint) >> 16) & 0xff)
				view.setUint8(offset + 50, (Number(tint) >> 8) & 0xff)
				view.setUint8(offset + 51, Number(tint) & 0xff)
			}
			offset += MAP_POINT_BYTES
		}
		view.setUint32(0, unlocated, true)
		return points.slice(0, offset)
	}

	// By id, as everywhere an item is looked up by one: only what is hidden is
	// left out unless `includeHidden`, which is for a session that has Hidden open
	getItem(
		database: Database,
		accountId: string,
		id: string,
		deleted = false,
		includeHidden = false,
	): PhotoItemDetail | undefined {
		const hash = idToHash(id)
		if (!hash) return
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const row = this.#prepare(
			database,
			'item-detail',
			`${photoLibraryCte(1, true)} ${ITEM_SELECT}, COALESCE((
					SELECT named_resource.original_filename
					FROM umbrel.photos_source_resources AS named_resource
					WHERE named_resource.account_id = COALESCE(logical_items.shared_owner_id, logical_items.account_id)
						AND (logical_items.shared_owner_id IS NOT NULL
							OR named_resource.source_id = logical_items.source_id)
						AND named_resource.content_hash = logical_items.content_hash
						AND named_resource.original_filename IS NOT NULL
					ORDER BY named_resource.resource_key LIMIT 1
				), name) AS file_name,
				size AS size_bytes,
				source_id, (SELECT source.name FROM umbrel.photos_sources AS source
					WHERE source.id = logical_items.source_id AND source.account_id = logical_items.account_id) AS source_name,
				source_type, root_virtual_path, relative_path,
				logical_created_at AS created_at, imported_at,
				camera_make, camera_model, lens, focal_length, aperture, exposure,
				iso, latitude, longitude, altitude, user_comment
				FROM logical_items
				WHERE content_hash IN (SELECT content_hash FROM requested_hashes) AND root_kind = ?
					AND (? OR is_hidden = 0)`,
		).get(hash, accountId, deleted ? 'trash' : 'home', Number(includeHidden)) as ItemDetailRow | undefined
		if (!row) return
		const albums = database
			.prepare(
				`SELECT DISTINCT album.id, album.name FROM umbrel.photos_album_items AS added
				JOIN umbrel.photos_albums AS album ON album.id = added.album_id
				WHERE added.content_hash = ? AND ${inAlbum('album')} AND ${addedItemVisible('?')}
				ORDER BY album.created_at, album.id`,
			)
			.all(hash, accountId, accountId, accountId) as Array<{id: string; name: string}>
		const people = facesAvailable(database) ? peopleOfItem(database, accountId, hash) : []
		return itemDetail(row, albums, people)
	}

	// People (see people.ts). The faces of contents the models have just looked
	// at are given to people here, for every account with the content;
	// resolves to the accounts whose people changed, and to those whose library
	// did: what someone is in whose photos are hidden is hidden as it is placed.
	assignFaces(database: Database, hashes: Buffer[]) {
		if (!facesAvailable(database)) return {people: [], library: []}
		this.syncPendingChanges(database)
		const {changed, toHide} = this.#people.assign(database, hashes)
		const library = [...toHide].flatMap(([accountId, hashes]) =>
			this.#setContentsHidden(database, accountId, hashes, true) ? [accountId] : [],
		)
		return {people: changed, library}
	}

	// After a write that did not happen, what was remembered of people is not so
	forgetPeople() {
		this.#people.forgetAll()
	}

	// Contents whose faces an account still has to place
	unassignedFaces(database: Database, limit: number) {
		if (!facesAvailable(database)) return []
		this.syncPendingChanges(database)
		return this.#people.unassigned(database, limit)
	}

	listPeople(database: Database, accountId: string, hidden: boolean) {
		if (!facesAvailable(database)) return []
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		return listPeople(database, accountId, hidden)
	}

	// The people in what is hidden (see people.ts)
	listHiddenPeople(database: Database, accountId: string) {
		if (!facesAvailable(database)) return []
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		return listHiddenPeople(database, accountId)
	}

	listPersonSuggestions(database: Database, accountId: string) {
		if (!facesAvailable(database)) return []
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		return suggestions(database, accountId)
	}

	// Resolves to whether there was anything to change
	changePeople(database: Database, accountId: string, change: PeopleChange): boolean {
		const hashes = (ids: string[]) => ids.map(idToHash).filter((hash) => hash !== undefined)
		switch (change.type) {
			case 'rename':
				return renamePerson(database, accountId, change.id, change.name)
			case 'setHidden':
				return setPersonHidden(database, accountId, change.id, change.hidden)
			case 'setCover':
				return setPersonCover(database, accountId, change.id, change.itemId ? idToHash(change.itemId) : undefined)
			case 'dismissSuggestion':
				return dismissSuggestion(database, accountId, change.id, change.candidateId)
			case 'merge':
				return this.#mergePeople(database, accountId, change.into, change.ids)
			case 'unmerge':
				return this.#unmergePerson(database, accountId, change.id)
			case 'removeItems':
				this.#people.forget(accountId)
				return removePersonContents(database, accountId, change.id, hashes(change.itemIds)) > 0
		}
	}

	// Whoever is merged into someone whose photos are hidden is hidden with them
	#mergePeople(database: Database, accountId: string, into: string, ids: string[]) {
		this.#people.forget(accountId)
		this.syncPendingChanges(database)
		const hides = database
			.prepare('SELECT hides_photos FROM umbrel.photos_people WHERE id = ? AND account_id = ?')
			.pluck()
			.get(into, accountId)
		const joining = hides ? contentsOfPeople(database, accountId, ids) : []
		if (!mergePeople(database, accountId, into, ids)) return false
		this.#setContentsHidden(database, accountId, joining, true)
		return true
	}

	// Whichever of their faces joins someone whose photos are hidden is hidden
	// with them
	#unmergePerson(database: Database, accountId: string, id: string) {
		if (!facesAvailable(database)) return false
		this.syncPendingChanges(database)
		const toHide = this.#people.unmerge(database, accountId, id)
		if (!toHide) return false
		this.#setContentsHidden(database, accountId, toHide, true)
		return true
	}

	neighbors(database: Database, accountId: string, id: string, filter: PhotoFilter) {
		const hash = idToHash(id)
		if (!hash) return
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		if (isSimpleFilter(filter)) {
			const where = filterQuery(filter)
			const current = database
				.prepare(
					`SELECT logical_taken_at FROM photos_library_items
				WHERE account_id = ? AND content_hash = ? AND ${where.sql}`,
				)
				.get(accountId, hash, ...where.parameters) as {logical_taken_at: number} | undefined
			if (!current) return
			const adjacent = (previous: boolean) =>
				database
					.prepare(
						`SELECT id FROM photos_library_items
				WHERE account_id = ? AND ${where.sql}
				AND (logical_taken_at ${previous ? '>' : '<'} ? OR (logical_taken_at = ? AND id ${previous ? '<' : '>'} ?))
				ORDER BY logical_taken_at ${previous ? 'ASC' : 'DESC'}, id ${previous ? 'DESC' : 'ASC'} LIMIT 1`,
					)
					.get(accountId, ...where.parameters, current.logical_taken_at, current.logical_taken_at, id) as
					| {id: string}
					| undefined
			const previous = adjacent(true)
			const next = adjacent(false)
			return {...(previous ? {prevId: previous.id} : {}), ...(next ? {nextId: next.id} : {})}
		}
		const where = filterQuery(filter)
		const result = database
			.prepare(
				`${filter.bounds ? PHOTO_LIBRARY_SCAN_CTE : PHOTO_LIBRARY_CTE}, filtered_items AS MATERIALIZED (
					SELECT id, logical_taken_at FROM logical_items WHERE ${where.sql}
				)
				SELECT (SELECT id FROM filtered_items
					WHERE logical_taken_at > current.logical_taken_at
						OR (logical_taken_at = current.logical_taken_at AND id < current.id)
					ORDER BY logical_taken_at ASC, id DESC LIMIT 1) AS previous,
					(SELECT id FROM filtered_items
					WHERE logical_taken_at < current.logical_taken_at
						OR (logical_taken_at = current.logical_taken_at AND id > current.id)
					ORDER BY logical_taken_at DESC, id LIMIT 1) AS next
				FROM filtered_items AS current WHERE current.id = ?`,
			)
			.get(accountId, ...where.parameters, id) as {previous: string | null; next: string | null} | undefined
		if (!result) return
		return {...(result.previous ? {prevId: result.previous} : {}), ...(result.next ? {nextId: result.next} : {})}
	}

	// With `mine`, of the account's own alone: what others share with it is
	// left out of everything but how much of it there is. What it takes up is
	// always its own, since what is shared takes up none of its space.
	summary(database: Database, accountId: string, mine = false) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const result = database
			.prepare(
				`${PHOTO_LIBRARY_CTE},
			library_items AS NOT MATERIALIZED (
				SELECT content_hash, root_kind, is_favorite, kind, size, logical_sub_kind, logical_taken_at, shared_owner_id
				FROM logical_items WHERE is_hidden = 0
			),
			summary_items AS NOT MATERIALIZED (
				SELECT * FROM library_items ${mine ? 'WHERE shared_owner_id IS NULL' : ''}
			)
			SELECT
				(SELECT json_object(
					'items', COUNT(*) FILTER (WHERE root_kind = 'home'),
					'favorites', COUNT(*) FILTER (WHERE root_kind = 'home' AND is_favorite = 1),
					'photos', COUNT(*) FILTER (WHERE root_kind = 'home' AND kind = 'photo'),
					'videos', COUNT(*) FILTER (WHERE root_kind = 'home' AND kind = 'video'),
					'deleted', COUNT(*) FILTER (WHERE root_kind = 'trash')
				) FROM summary_items) AS counts,
				(SELECT json_object(
					'shared', COUNT(*) FILTER (WHERE shared_owner_id IS NOT NULL),
					'size_bytes', COALESCE(SUM(size) FILTER (WHERE shared_owner_id IS NULL), 0)
				) FROM library_items WHERE root_kind = 'home') AS library,
				(SELECT json_group_object(value, count) FROM (
					SELECT logical_sub_kind AS value, COUNT(*) AS count FROM summary_items
					WHERE root_kind = 'home' AND logical_sub_kind IS NOT NULL GROUP BY logical_sub_kind
				)) AS sub_kinds,
				(SELECT json_group_object(value, count) FROM (
					SELECT location.source_id AS value, COUNT(*) AS count FROM summary_items AS item
					JOIN (SELECT DISTINCT content_hash, root_kind, source_id FROM authorized_locations) AS location
						ON location.content_hash = item.content_hash AND location.root_kind = item.root_kind
					WHERE item.root_kind = 'home' GROUP BY location.source_id
				)) AS by_source,
				(SELECT json_group_array(json_object('year', year, 'month', month, 'count', count)) FROM (
					SELECT CAST(strftime('%Y', logical_taken_at / 1000, 'unixepoch') AS INTEGER) AS year,
						CAST(strftime('%m', logical_taken_at / 1000, 'unixepoch') AS INTEGER) AS month,
						COUNT(*) AS count FROM summary_items WHERE root_kind = 'home'
					GROUP BY year, month ORDER BY year DESC, month DESC
				)) AS months
		`,
			)
			.get(accountId) as {counts: string; library: string; sub_kinds: string; by_source: string; months: string}
		const row = JSON.parse(result.counts) as Record<string, number>
		const library = JSON.parse(result.library) as Record<string, number>
		const subKinds = JSON.parse(result.sub_kinds) as Record<string, number>
		const bySource = JSON.parse(result.by_source) as Record<string, number>
		const months = (JSON.parse(result.months) as Array<{year: number | null; month: number | null; count: number}>).map(
			({year, month, count}) => ({year: Number(year), month: Number(month), count: Number(count)}),
		)
		return {
			counts: {
				items: Number(row.items),
				favorites: Number(row.favorites),
				photos: Number(row.photos),
				videos: Number(row.videos),
				deleted: Number(row.deleted),
				shared: Number(library.shared),
			},
			sizeBytes: Number(library.size_bytes),
			bySubKind: {
				live: Number(subKinds.live ?? 0),
				panorama: Number(subKinds.panorama ?? 0),
				screenshot: Number(subKinds.screenshot ?? 0),
				spherical: Number(subKinds.spherical ?? 0),
			},
			bySource,
			months,
		}
	}

	setFavorite(database: Database, accountId: string, ids: string[], favorite: boolean): number {
		if (!database.inTransaction)
			return database.transaction(() => this.setFavorite(database, accountId, ids, favorite)).immediate()
		const hashes = this.#accessibleHashes(database, accountId, ids)
		let changes = 0
		for (const hash of hashes) {
			if (this.#ensureContentState(database, accountId, hash)) {
				this.#refreshEffectiveTakenAt(database, accountId, [hash])
			}
			changes += database
				.prepare(
					`UPDATE umbrel.photos_content_state SET is_favorite = ?
					WHERE account_id = ? AND content_hash = ? AND is_favorite IS NOT ?`,
				)
				.run(Number(favorite), accountId, hash, Number(favorite)).changes
			database
				.prepare('UPDATE photos_library_items SET is_favorite = ? WHERE account_id = ? AND content_hash = ?')
				.run(Number(favorite), accountId, hash)
			database
				.prepare('DELETE FROM umbrel.photos_read_model_dirty_contents WHERE account_id = ? AND content_hash = ?')
				.run(accountId, hash)
		}
		if (changes) this.#advanceProjectionGeneration(database)
		return changes
	}

	// Hides items, or brings them back to the library. Kept with favorites by
	// content hash, so every copy of the same bytes is hidden together, and so
	// is a copy that turns up later. In Trash nothing is hidden (see
	// library-sql.ts): there the read model's rows stay as they are.
	setHidden(database: Database, accountId: string, ids: string[], hidden: boolean): number {
		if (!database.inTransaction)
			return database.transaction(() => this.setHidden(database, accountId, ids, hidden)).immediate()
		const hashes = this.#accessibleHashes(database, accountId, ids)
		const changes = this.#setContentsHidden(database, accountId, hashes, hidden)
		if (!hidden) stopHidingPhotos(database, accountId, hashes)
		return changes
	}

	// Hides everything these people are in, and whatever they are recognised in
	// from now on (see assignFaces). Or brings it back, all of it, hidden with
	// them or on its own, but for what someone else is in whose photos stay
	// hidden. What is in Trash goes with it: restored, it is where it belongs.
	setPeoplePhotosHidden(database: Database, accountId: string, ids: string[], hidden: boolean): number {
		if (!database.inTransaction)
			return database.transaction(() => this.setPeoplePhotosHidden(database, accountId, ids, hidden)).immediate()
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		setPeopleHidePhotos(database, accountId, ids, hidden)
		const hashes = contentsOfPeople(database, accountId, ids)
		const kept = hidden ? undefined : keptHidden(database, accountId, hashes, ids)
		return this.#setContentsHidden(
			database,
			accountId,
			kept ? hashes.filter((hash) => !kept.has(hash.toString('hex'))) : hashes,
			hidden,
		)
	}

	// What setPeoplePhotosHidden would move: how many items, and how many would
	// stay hidden for someone else's sake
	countPeoplePhotos(database: Database, accountId: string, ids: string[], hidden: boolean) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const hashes = contentsOfPeople(database, accountId, ids, Number(!hidden))
		const kept = hidden ? 0 : keptHidden(database, accountId, hashes, ids).size
		return {count: hashes.length - kept, kept}
	}

	#setContentsHidden(database: Database, accountId: string, hashes: Buffer[], hidden: boolean) {
		const known = database
			.prepare('SELECT 1 FROM umbrel.photos_content_state WHERE account_id = ? AND content_hash = ?')
			.pluck()
		const added = hashes.filter(
			(hash) => !known.get(accountId, hash) && this.#ensureContentState(database, accountId, hash),
		)
		this.#refreshEffectiveTakenAt(database, accountId, added)
		const setState = database.prepare(
			`UPDATE umbrel.photos_content_state SET is_hidden = ?
			WHERE account_id = ? AND content_hash = ? AND is_hidden IS NOT ?`,
		)
		const setItem = database.prepare(
			"UPDATE photos_library_items SET is_hidden = ? WHERE account_id = ? AND content_hash = ? AND root_kind = 'home'",
		)
		const projected = database.prepare(
			'DELETE FROM umbrel.photos_read_model_dirty_contents WHERE account_id = ? AND content_hash = ?',
		)
		const moved: Buffer[] = []
		for (const hash of hashes) {
			if (setState.run(Number(hidden), accountId, hash, Number(hidden)).changes) moved.push(hash)
			setItem.run(Number(hidden), accountId, hash)
			projected.run(accountId, hash)
		}
		if (moved.length === 0) return 0
		// What an account hides it shares with nobody (see
		// PhotosReadModel.refreshShared): whoever it was shared with loses it
		// with the next sync, and has it again once it is brought back
		this.#readModel.journalShares(database, moved)
		this.#advanceProjectionGeneration(database)
		return moved.length
	}

	// Whether the library has anything hidden: all that is said of Hidden
	// before it is opened, never how much
	hasHidden(database: Database, accountId: string) {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		return Boolean(
			database
				.prepare(
					"SELECT 1 FROM photos_library_items WHERE account_id = ? AND root_kind = 'home' AND is_hidden = 1 LIMIT 1",
				)
				.get(accountId),
		)
	}

	// Where each item's file is, to read it: in Home if it is there, else in
	// Trash. What is hidden only with `includeHidden` (see getItem), so a hidden
	// item that is also in Trash is found there. One that someone else shares is
	// read from where its owner keeps it, as its owner: `owner` says who, with
	// the revision the index knows the file by, which the file must still be
	// when it is opened. The path is never shown to the one it is shared with.
	resolveItems(database: Database, accountId: string, ids: string[], includeHidden = false) {
		const hashes = uniqueBuffers(ids.map(idToHash).filter((hash): hash is Buffer => hash !== undefined))
		if (hashes.length === 0) return []
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const resolved = new Map<string, ResolvedItem>()
		for (const batch of hashBatches(hashes)) {
			const target = targetedHashes(batch)!
			const rows = this.#prepare(
				database,
				`resolve-items:${target.capacity}`,
				`${photoLibraryCte(target.capacity)}
					SELECT item.id, item.shared_owner_id, item.modified_ms,
						COALESCE(theirs.root_virtual_path, item.root_virtual_path) AS root_virtual_path,
						COALESCE(theirs.relative_path, item.relative_path) AS relative_path,
						entries.inode, entries.size, entries.modified_ns, entries.ctime_ns
					FROM logical_items AS item
					LEFT JOIN photos_library_items AS theirs INDEXED BY photos_library_items_key
						ON theirs.account_id = item.shared_owner_id AND theirs.content_hash = item.content_hash
						AND theirs.root_kind = 'home' AND theirs.shared_owner_id IS NULL
					LEFT JOIN entries ON entries.id = theirs.entry_id
					WHERE item.content_hash IN (SELECT content_hash FROM requested_hashes)
						AND (? OR item.is_hidden = 0)
					ORDER BY item.id, item.root_kind = 'home' DESC`,
			).all(...target.parameters, accountId, Number(includeHidden)) as Array<{
				id: string
				shared_owner_id: string | null
				modified_ms: number
				root_virtual_path: string | null
				relative_path: string | null
				inode: string | null
				size: number | null
				modified_ns: string | null
				ctime_ns: string | null
			}>
			for (const row of rows) {
				if (resolved.has(row.id) || row.root_virtual_path === null || row.relative_path === null) continue
				const owner = sharedFileOwner(row)
				// What is shared can only be read as the file the index knows
				if (row.shared_owner_id !== null && !owner) continue
				resolved.set(row.id, {
					id: row.id,
					path: joinVirtualPath(row.root_virtual_path, row.relative_path),
					modifiedMs: Number(row.modified_ms),
					...(owner ? {owner} : {}),
				})
			}
		}
		return [...resolved.values()].sort((left, right) => left.id.localeCompare(right.id))
	}

	resolveItemFiles(database: Database, accountId: string, ids: string[] | undefined, rootKind: PhotoRootKind) {
		let hashes = ids ? ids.map(idToHash).filter((hash): hash is Buffer => hash !== undefined) : undefined
		if (hashes) hashes = this.#withLiveCompanions(database, accountId, hashes, rootKind)
		const hashFilter = hashes?.length ? `AND contents.blake3 IN (${hashes.map(() => '?').join(', ')})` : ''
		if (hashes && hashes.length === 0) return []
		return (
			database
				.prepare(
					`SELECT lower(hex(contents.blake3)) AS id, index_roots.virtual_path, entries.relative_path,
						entries.inode, entries.size, entries.modified_ns, entries.ctime_ns
					FROM index_roots
					JOIN entries ON entries.root_id = index_roots.id
					JOIN contents ON contents.id = entries.content_id
					JOIN media_metadata ON media_metadata.content_id = contents.id AND media_metadata.state = 'ready'
					WHERE index_roots.owner_id = ? AND index_roots.kind = ? ${hashFilter}
						AND entries.type = 'file' AND entries.hidden = 0
					ORDER BY index_roots.virtual_path, entries.relative_path`,
				)
				.all(accountId, rootKind, ...(hashes ?? [])) as Array<{
				id: string
				virtual_path: string
				relative_path: string
				inode: string
				size: number
				modified_ns: string
				ctime_ns: string
			}>
		).map((row) => ({
			id: row.id,
			path: joinVirtualPath(row.virtual_path, row.relative_path),
			revision: {
				inode: row.inode,
				size: Number(row.size),
				modifiedNs: row.modified_ns,
				ctimeNs: row.ctime_ns,
			},
		}))
	}

	// The motion half of a Live Photo, which is hidden with its still (see
	// getItem), and for one someone else shares is its owner's, read as
	// resolveItems says
	resolveLiveCompanion(
		database: Database,
		accountId: string,
		id: string,
		includeHidden = false,
	): ResolvedItem | undefined {
		const stillHash = idToHash(id)
		if (!stillHash) return
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const still = this.#prepare(
			database,
			'live-companion-still',
			`SELECT shared_owner_id, is_hidden FROM photos_library_items INDEXED BY photos_library_items_key
			WHERE account_id = ? AND content_hash = ? ORDER BY root_kind = 'home' DESC LIMIT 1`,
		).get(accountId, stillHash) as {shared_owner_id: string | null; is_hidden: number} | undefined
		if (!still) return
		// What is shared is its owner's Home and never their Trash: a statement
		// of its own, as statements are kept by name
		const shared = still.shared_owner_id !== null
		// What is shared is hidden by the one it is shared with, for themselves:
		// its owner never shares what they hide (see refreshShared)
		if (shared && still.is_hidden && !includeHidden) return
		const row = this.#prepare(
			database,
			shared ? 'live-companion-shared' : 'live-companion',
			`${photoLibraryCte(1)} SELECT lower(hex(pair.motion_hash)) AS id,
					motion.root_virtual_path, motion.relative_path, motion.shared_owner_id,
					entries.inode, entries.size, entries.modified_ns, entries.ctime_ns
				FROM active_live_pairs AS pair
				JOIN logical_items AS still ON still.content_hash = pair.still_hash
					AND still.account_id = pair.account_id AND still.root_kind = pair.root_kind
				JOIN authorized_locations AS motion ON motion.content_hash = pair.motion_hash
					AND motion.account_id = pair.account_id AND motion.root_kind = pair.root_kind
				JOIN entries ON entries.id = motion.entry_id
				WHERE pair.still_hash IN (SELECT content_hash FROM requested_hashes)
					AND still.shared_owner_id IS NULL AND motion.shared_owner_id IS NULL
					AND (? OR still.is_hidden = 0)
					${shared ? "AND pair.root_kind = 'home'" : ''}
				ORDER BY pair.root_kind = 'home' DESC, motion.root_virtual_path, motion.relative_path LIMIT 1`,
		).get(stillHash, still.shared_owner_id ?? accountId, Number(includeHidden && !shared)) as
			| {
					id: string
					root_virtual_path: string
					relative_path: string
					inode: string | null
					size: number | null
					modified_ns: string | null
					ctime_ns: string | null
			  }
			| undefined
		if (!row) return
		const owner = sharedFileOwner({...row, shared_owner_id: still.shared_owner_id})
		if (shared && !owner) return
		return {
			id: row.id,
			path: joinVirtualPath(row.root_virtual_path, row.relative_path),
			...(owner ? {owner} : {}),
		}
	}

	// The albums an account is in: its own, and the ones shared with it. Each
	// holds, of the account's library, what someone in it added and can still
	// see, once however many of them added it.
	listAlbums(database: Database, accountId: string): PhotoAlbum[] {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const account = '(SELECT account_id FROM requested_account)'
		const held = (item: string) =>
			`${item}.content_hash = added.content_hash AND ${item}.root_kind = 'home' AND ${item}.is_hidden = 0
				AND ${addedItemVisible(`${item}.account_id`)}`
		return (
			database
				.prepare(
					`${PHOTO_LIBRARY_CTE} SELECT album.id, album.name, album.created_at, album.account_id AS owner_id,
						album.shared_with_everyone,
						CASE WHEN EXISTS (
							SELECT 1 FROM umbrel.photos_album_items AS added
							JOIN logical_items AS chosen ON ${held('chosen')}
							WHERE added.album_id = album.id AND added.content_hash = album.cover_content_hash
						) THEN lower(hex(album.cover_content_hash)) ELSE (
							SELECT newest.id FROM umbrel.photos_album_items AS added
							JOIN logical_items AS newest ON ${held('newest')}
							WHERE added.album_id = album.id
							ORDER BY newest.logical_taken_at DESC, newest.id LIMIT 1
						) END AS cover_id,
						COUNT(DISTINCT item.content_hash) AS count,
						MIN(item.logical_taken_at) AS taken_from,
						MAX(item.logical_taken_at) AS taken_to,
						(SELECT json_group_array(account_id) FROM (
							SELECT account_id FROM umbrel.photos_album_members
							WHERE album_id = album.id ORDER BY added_at, account_id
						)) AS members,
						(SELECT added_at FROM umbrel.photos_album_members
							WHERE album_id = album.id AND account_id = ${account}) AS joined_at
					FROM umbrel.photos_albums AS album
					LEFT JOIN umbrel.photos_album_items AS added ON added.album_id = album.id
					LEFT JOIN logical_items AS item ON ${held('item')}
					WHERE ${inAlbum('album', account)}
					GROUP BY album.id
					-- What others share comes first, the latest to arrive before the rest
					ORDER BY joined_at IS NULL, joined_at DESC, album.created_at, album.id`,
				)
				.all(accountId) as Array<{
				id: string
				name: string
				created_at: number
				owner_id: string
				shared_with_everyone: number
				cover_id: string | null
				count: number
				taken_from: number | null
				taken_to: number | null
				members: string
				joined_at: number | null
			}>
		).map((row) => ({
			id: row.id,
			name: row.name,
			count: Number(row.count),
			...(row.cover_id ? {coverId: row.cover_id} : {}),
			...(row.taken_from === null ? {} : {takenFrom: Number(row.taken_from)}),
			...(row.taken_to === null ? {} : {takenTo: Number(row.taken_to)}),
			createdAt: Number(row.created_at),
			ownerId: row.owner_id,
			sharedWith: JSON.parse(row.members) as string[],
			sharedWithEveryone: Boolean(row.shared_with_everyone),
			...(row.joined_at === null ? {} : {joinedAt: Number(row.joined_at)}),
		}))
	}

	createAlbum(database: Database, accountId: string, name: string, ids: string[] = []) {
		const id = randomUUID()
		const createdAt = Date.now()
		const create = database.transaction(() => {
			database
				.prepare('INSERT INTO umbrel.photos_albums(id, account_id, name, created_at) VALUES (?, ?, ?, ?)')
				.run(id, accountId, name, createdAt)
			this.addAlbumItems(database, accountId, id, ids)
		})
		create.immediate()
		return this.listAlbums(database, accountId).find((album) => album.id === id)!
	}

	renameAlbum(database: Database, accountId: string, id: string, name: string) {
		return database
			.prepare('UPDATE umbrel.photos_albums SET name = ? WHERE id = ? AND account_id = ?')
			.run(name, id, accountId).changes
	}

	setAlbumCover(database: Database, accountId: string, id: string, itemId?: string) {
		const hash = itemId ? idToHash(itemId) : undefined
		if (itemId && !hash) return 0
		if (hash) {
			this.#ensureSource(database, accountId)
			this.syncPendingChanges(database)
			const member = database
				.prepare(
					`${PHOTO_LIBRARY_CTE} SELECT 1 FROM umbrel.photos_album_items
					JOIN logical_items ON logical_items.content_hash = umbrel.photos_album_items.content_hash
					WHERE umbrel.photos_album_items.album_id = ? AND umbrel.photos_album_items.content_hash = ?
						AND logical_items.root_kind = 'home'`,
				)
				.get(accountId, id, hash)
			if (!member) return 0
		}
		return database
			.prepare('UPDATE umbrel.photos_albums SET cover_content_hash = ? WHERE id = ? AND account_id = ?')
			.run(hash ?? null, id, accountId).changes
	}

	deleteAlbum(database: Database, accountId: string, id: string) {
		return database.prepare('DELETE FROM umbrel.photos_albums WHERE id = ? AND account_id = ?').run(id, accountId)
			.changes
	}

	// Anyone in an album can add what they can see to it, their own or not:
	// it stays in the album while they can see it (see listAlbums)
	addAlbumItems(database: Database, accountId: string, albumId: string, ids: string[]) {
		if (!this.#albumOwner(database, accountId, albumId)) return 0
		let changes = 0
		for (const hash of this.#accessibleHashes(database, accountId, ids)) {
			changes += this.#addAlbumHash(database, accountId, albumId, hash)
		}
		return changes
	}

	// An album's owner takes a photo out for everyone who added it; anyone
	// else takes out what they added themselves. Returns how many are no
	// longer in the album: one that someone else added too still is.
	removeAlbumItems(database: Database, accountId: string, albumId: string, ids: string[]): number {
		if (!database.inTransaction)
			return database.transaction(() => this.removeAlbumItems(database, accountId, albumId, ids)).immediate()
		const owner = this.#albumOwner(database, accountId, albumId)
		if (!owner) return 0
		const remove = database.prepare(
			`DELETE FROM umbrel.photos_album_items WHERE album_id = ? AND content_hash = ?
			${owner === accountId ? '' : 'AND added_by = ?'}`,
		)
		const remains = database
			.prepare('SELECT 1 FROM umbrel.photos_album_items WHERE album_id = ? AND content_hash = ?')
			.pluck()
		let removed = 0
		for (const hash of uniqueBuffers(ids.map(idToHash).filter((value): value is Buffer => value !== undefined))) {
			const {changes} = remove.run(albumId, hash, ...(owner === accountId ? [] : [accountId]))
			if (changes > 0 && (owner === accountId || !remains.get(albumId, hash))) removed++
		}
		return removed
	}

	// Everyone in an album that is shared: nobody, for one that is not
	albumAccounts(database: Database, albumId: string) {
		return database
			.prepare(
				`SELECT account_id FROM umbrel.photos_album_members WHERE album_id = @albumId
				UNION SELECT account_id FROM umbrel.photos_albums
				WHERE id = @albumId AND EXISTS (SELECT 1 FROM umbrel.photos_album_members WHERE album_id = @albumId)`,
			)
			.pluck()
			.all({albumId}) as string[]
	}

	// Who an account shares its library with, and who shares theirs with it
	librarySharing(database: Database, accountId: string) {
		const accounts = (sql: string) => database.prepare(sql).pluck().all(accountId) as string[]
		return {
			sharedWith: accounts(
				'SELECT account_id FROM umbrel.photos_library_shares WHERE owner_id = ? ORDER BY created_at, account_id',
			),
			sharedBy: accounts(
				'SELECT owner_id FROM umbrel.photos_library_shares WHERE account_id = ? ORDER BY created_at, owner_id',
			),
		}
	}

	// What goes with an account when it is deleted: the albums it shares with
	// others, and whether it shares its library
	accountSharing(database: Database, accountId: string) {
		return database
			.prepare(
				`SELECT (SELECT COUNT(*) FROM umbrel.photos_albums AS album WHERE album.account_id = @accountId
					AND EXISTS (SELECT 1 FROM umbrel.photos_album_members WHERE album_id = album.id)) AS albums,
				(SELECT COUNT(*) FROM umbrel.photos_library_shares WHERE owner_id = @accountId) AS libraries`,
			)
			.get({accountId}) as {albums: number; libraries: number}
	}

	// A change to who shares what with whom. Every account with access to an
	// album or a library has a row saying so, so sharing is adding one and
	// leaving is deleting one's own: someone who left has access again only
	// when they are added again. Only an album's owner, and a library's,
	// chooses who it is shared with.
	//
	// Resolves to the accounts whose Photos it changed, or to nothing where
	// there was nothing to change.
	changeSharing(database: Database, accountId: string, change: SharingChange): string[] | undefined {
		if (!database.inTransaction)
			return database.transaction(() => this.changeSharing(database, accountId, change)).immediate()
		const albumId = 'albumId' in change ? change.albumId : undefined
		const before = albumId ? this.albumAccounts(database, albumId) : []
		const owns =
			albumId !== undefined &&
			Boolean(
				database.prepare('SELECT 1 FROM umbrel.photos_albums WHERE id = ? AND account_id = ?').get(albumId, accountId),
			)
		const run = (sql: string, ...parameters: unknown[]) => database.prepare(sql).run(...parameters).changes
		const addToAlbum = (member: string) =>
			member === accountId
				? 0
				: run(
						`INSERT INTO umbrel.photos_album_members(album_id, account_id, added_at) VALUES (?, ?, ?)
						ON CONFLICT DO NOTHING`,
						albumId,
						member,
						Date.now(),
					)
		let changes = 0
		let others: string[] = []
		switch (change.type) {
			case 'shareAlbum':
				if (!owns) return
				changes = addToAlbum(change.accountId)
				break
			case 'unshareAlbum':
				if (!owns) return
				changes = run(
					'DELETE FROM umbrel.photos_album_members WHERE album_id = ? AND account_id = ?',
					albumId,
					change.accountId,
				)
				break
			// With everyone, which is every account there is now, and each one
			// made from now on (see addAccount). Without, whoever it is shared
			// with stays until they are taken out one by one.
			case 'setAlbumEveryone':
				if (!owns) return
				changes = run(
					'UPDATE umbrel.photos_albums SET shared_with_everyone = ? WHERE id = ? AND shared_with_everyone <> ?',
					Number(change.everyone),
					albumId,
					Number(change.everyone),
				)
				if (change.everyone) for (const member of change.accountIds) changes += addToAlbum(member)
				break
			case 'leaveAlbum':
				changes = run(
					'DELETE FROM umbrel.photos_album_members WHERE album_id = ? AND account_id = ?',
					albumId,
					accountId,
				)
				break
			case 'shareLibrary':
				if (change.accountId === accountId) return
				changes = run(
					`INSERT INTO umbrel.photos_library_shares(owner_id, account_id, created_at) VALUES (?, ?, ?)
					ON CONFLICT DO NOTHING`,
					accountId,
					change.accountId,
					Date.now(),
				)
				others = [change.accountId]
				break
			case 'unshareLibrary':
				changes = run(
					'DELETE FROM umbrel.photos_library_shares WHERE owner_id = ? AND account_id = ?',
					accountId,
					change.accountId,
				)
				others = [change.accountId]
				break
			case 'leaveLibrary':
				changes = run(
					'DELETE FROM umbrel.photos_library_shares WHERE owner_id = ? AND account_id = ?',
					change.ownerId,
					accountId,
				)
				others = [change.ownerId]
				break
		}
		if (!changes) return
		const touched = this.syncChangedContents(database)
		const after = albumId ? this.albumAccounts(database, albumId) : []
		return [...new Set([accountId, ...others, ...before, ...after, ...touched])]
	}

	// A new account is in every album that is shared with everyone. Its rows
	// are added before the account itself is, so that it is never there
	// without them: see User.createUser.
	addAccount(database: Database, accountId: string): number {
		if (!database.inTransaction) return database.transaction(() => this.addAccount(database, accountId)).immediate()
		const {changes} = database
			.prepare(
				`INSERT INTO umbrel.photos_album_members(album_id, account_id, added_at)
				SELECT id, @accountId, @now FROM umbrel.photos_albums
				WHERE shared_with_everyone = 1 AND account_id <> @accountId
				ON CONFLICT DO NOTHING`,
			)
			.run({accountId, now: Date.now()})
		return changes
	}

	// Takes out of every album and library share the accounts that are not
	// among the ones there are: an account that was being made when umbreld
	// stopped has rows and was never there
	pruneSharingAccounts(database: Database, accountIds: string[]): number {
		if (!database.inTransaction)
			return database.transaction(() => this.pruneSharingAccounts(database, accountIds)).immediate()
		const known = JSON.stringify(accountIds)
		const gone = 'NOT IN (SELECT value FROM json_each(?))'
		let changes = 0
		changes += database.prepare(`DELETE FROM umbrel.photos_album_members WHERE account_id ${gone}`).run(known).changes
		changes += database
			.prepare(`DELETE FROM umbrel.photos_library_shares WHERE owner_id ${gone} OR account_id ${gone}`)
			.run(known, known).changes
		return changes
	}

	listSources(database: Database, accountId: string): PhotoSource[] {
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const sources: PhotoSource[] = (
			database
				.prepare(
					// Of what is in the library and not the Trash: a copy in the Trash
					// puts nothing in a source, least of all what someone else shares
					`${PHOTO_LIBRARY_CTE}, source_memberships AS MATERIALIZED (
						SELECT DISTINCT content_hash, source_id FROM authorized_locations WHERE root_kind = 'home'
					), source_counts AS (
						SELECT membership.source_id,
							COUNT(*) FILTER (WHERE item.kind = 'photo') AS photos,
							COUNT(*) FILTER (WHERE item.kind = 'video') AS videos,
							SUM(item.size) AS size_bytes
						FROM logical_items AS item JOIN source_memberships AS membership
							ON membership.content_hash = item.content_hash
						-- As the library counts them: a source's count beside the library's
						-- would otherwise tell how much is hidden
						WHERE item.root_kind = 'home' AND item.is_hidden = 0 GROUP BY membership.source_id
					)
					SELECT source.*, ${photoSourceTypeSql('source')} AS shown_type, COALESCE(counts.photos, 0) AS photos,
						COALESCE(counts.videos, 0) AS videos, COALESCE(counts.size_bytes, 0) AS size_bytes
					FROM umbrel.photos_sources AS source LEFT JOIN source_counts AS counts ON counts.source_id = source.id
					WHERE source.account_id = ? ORDER BY source.created_at`,
				)
				.all(accountId, accountId) as Array<{
				id: string
				type: 'umbrel' | 'iphone'
				shown_type: PhotoSourceType
				name: string
				last_import_at: number | null
				created_at: number
				scope_mode: PhotoScopeMode | null
				scope_paths: string | null
				photos: number
				videos: number
				size_bytes: number
			}>
		).map((row) => ({
			id: row.id,
			type: row.shown_type,
			name: row.name,
			...(row.last_import_at === null ? {} : {lastImportAt: Number(row.last_import_at)}),
			createdAt: Number(row.created_at),
			stats: {photos: Number(row.photos), videos: Number(row.videos), sizeBytes: Number(row.size_bytes)},
			...(row.type === 'umbrel' && row.scope_mode
				? {scope: {mode: row.scope_mode, paths: parseStringArray(row.scope_paths)}}
				: {}),
		}))
		return [...sources, ...this.#accountSources(database, accountId)]
	}

	// Each account that shares something with this one is a source of its
	// own: one that shares its library, whatever is in it, and one that
	// passed on anything this account's library now holds
	#accountSources(database: Database, accountId: string): PhotoSource[] {
		const libraries = new Map(
			(
				database
					.prepare('SELECT owner_id, created_at FROM umbrel.photos_library_shares WHERE account_id = ?')
					.all(accountId) as Array<{owner_id: string; created_at: number}>
			).map((row) => [row.owner_id, Number(row.created_at)]),
		)
		const counts = new Map(
			(
				database
					.prepare(
						`SELECT substr(location.source_id, ${SHARED_SOURCE_PREFIX.length + 1}) AS account_id,
							COUNT(*) FILTER (WHERE item.kind = 'photo') AS photos,
							COUNT(*) FILTER (WHERE item.kind = 'video') AS videos
						FROM photos_library_locations AS location INDEXED BY photos_library_locations_source
						JOIN photos_library_items AS item INDEXED BY photos_library_items_key
							ON item.account_id = location.account_id AND item.content_hash = location.content_hash
							AND item.root_kind = location.root_kind
						WHERE location.account_id = ? AND location.source_id >= ? AND location.source_id < ?
							AND location.root_kind = 'home' AND item.is_hidden = 0
						GROUP BY location.source_id`,
					)
					// Every source id with the prefix: up to the character after its last
					.all(accountId, SHARED_SOURCE_PREFIX, `${SHARED_SOURCE_PREFIX.slice(0, -1)};`) as Array<{
					account_id: string
					photos: number
					videos: number
				}>
			).map((row) => [row.account_id, row]),
		)
		return [...new Set([...libraries.keys(), ...counts.keys()])].sort().map((sharer) => ({
			id: `${SHARED_SOURCE_PREFIX}${sharer}`,
			type: 'account' as const,
			name: '',
			createdAt: libraries.get(sharer) ?? 0,
			stats: {
				photos: Number(counts.get(sharer)?.photos ?? 0),
				videos: Number(counts.get(sharer)?.videos ?? 0),
				sizeBytes: 0,
			},
			accountId: sharer,
			sharesLibrary: libraries.has(sharer),
		}))
	}

	updateSource(database: Database, accountId: string, id: string, scope?: {mode: PhotoScopeMode; paths: string[]}) {
		const source = database
			.prepare('SELECT type FROM umbrel.photos_sources WHERE id = ? AND account_id = ?')
			.get(id, accountId) as {type: 'umbrel' | 'iphone'} | undefined
		if (!source) return
		if (scope) {
			if (source.type !== 'umbrel') throw new Error('[photos-source-scope-unsupported]')
			const root = (
				database.prepare("SELECT virtual_path FROM index_roots WHERE owner_id = ? AND kind = 'home'").get(accountId) as
					| {virtual_path: string}
					| undefined
			)?.virtual_path
			if (!root) throw new Error('[photos-invalid-scope-path]')
			const paths = [...new Set(scope.paths.map((path) => nodePath.posix.normalize(path)))]
			if (paths.some((path) => path !== root && !path.startsWith(`${root}/`))) {
				throw new Error('[photos-invalid-scope-path]')
			}
			const update = database.transaction(() => {
				database
					.prepare('UPDATE umbrel.photos_sources SET scope_mode = ?, scope_paths = ? WHERE id = ? AND account_id = ?')
					.run(scope.mode, JSON.stringify(paths), id, accountId)
				this.#refreshEffectiveTakenAt(database, accountId)
			})
			update.immediate()
		}
		return this.listSources(database, accountId).find((candidate) => candidate.id === id)
	}

	removeSource(database: Database, accountId: string, id: string, _keepItems: boolean) {
		const source = database
			.prepare('SELECT type FROM umbrel.photos_sources WHERE id = ? AND account_id = ?')
			.get(id, accountId) as {type: string} | undefined
		if (!source || source.type === 'umbrel') return false
		const remove = database.transaction(() => {
			const replacement = this.#ensureSource(database, accountId)
			database
				.prepare(
					`UPDATE umbrel.photos_content_state SET source_id = COALESCE((
						SELECT MIN(other.source_id) FROM umbrel.photos_source_resources AS other
						WHERE other.account_id = photos_content_state.account_id
							AND other.content_hash = photos_content_state.content_hash AND other.source_id <> ?
					), ?) WHERE source_id = ? AND account_id = ?`,
				)
				.run(id, replacement, id, accountId)
			database.prepare('DELETE FROM umbrel.photos_sources WHERE id = ? AND account_id = ?').run(id, accountId)
			this.#refreshEffectiveTakenAt(database, accountId)
		})
		remove.immediate()
		return true
	}

	removeAccount(database: Database, accountId: string) {
		const remove = database.transaction(() => {
			database.prepare('DELETE FROM umbrel.photos_content_state WHERE account_id = ?').run(accountId)
			database.prepare('DELETE FROM umbrel.photos_albums WHERE account_id = ?').run(accountId)
			// Everything it shared goes with it, and it leaves what was shared
			// with it, taking what it added to others' albums
			database.prepare('DELETE FROM umbrel.photos_album_members WHERE account_id = ?').run(accountId)
			database.prepare('DELETE FROM umbrel.photos_album_items WHERE added_by = ?').run(accountId)
			database
				.prepare('DELETE FROM umbrel.photos_library_shares WHERE owner_id = ? OR account_id = ?')
				.run(accountId, accountId)
			// Their people, and with each whatever was said about who they are not
			database.prepare('DELETE FROM umbrel.photos_faces WHERE account_id = ?').run(accountId)
			database.prepare('DELETE FROM umbrel.photos_people WHERE account_id = ?').run(accountId)
			this.#people.forget(accountId)
			const changes = database.prepare('DELETE FROM umbrel.photos_sources WHERE account_id = ?').run(accountId).changes
			this.#readModel.removeAccount(database, accountId)
			this.#advanceProjectionGeneration(database)
			return changes
		})
		return remove.immediate()
	}

	indexingState(database: Database, accountId: string): PhotoIndexingState {
		this.#ensureSource(database, accountId)
		const root = database
			.prepare("SELECT state, last_error FROM index_roots WHERE owner_id = ? AND kind = 'home'")
			.get(accountId) as {state: 'warming' | 'ready' | 'degraded'; last_error: string | null} | undefined
		if (!root || root.state === 'warming') return {phase: 'indexing'}
		const counts = this.#indexingStatus.counts(database, accountId, !this.#readonly)
		const total = Number(counts.total)
		const completed = Number(counts.completed)
		const failures = Number(counts.failures)
		const percentage = total === 0 ? 100 : floorToTenthPercent((completed / total) * 100)
		if (root.state === 'degraded') {
			return {phase: 'degraded', completed, total, percentage, ...(root.last_error ? {error: root.last_error} : {})}
		}
		// Failed items keep retrying with backoff and never count as completed.
		// Keep enriching until every item is either completed or failed, so an
		// early failure doesn't report the partial library as degraded.
		if (completed + failures < total) return {phase: 'enriching', completed, total, percentage}
		if (failures > 0) {
			return {phase: 'degraded', completed, total, percentage, error: 'Some media could not be prepared'}
		}
		return {phase: 'ready', completed, total, percentage: 100}
	}

	#ensureContentState(database: Database, accountId: string, hash: Buffer) {
		const sourceId = this.#ensureSource(database, accountId)
		return (
			database
				.prepare(
					`INSERT INTO umbrel.photos_content_state(
						account_id, content_hash, source_id, is_favorite, imported_at
					) VALUES (?, ?, ?, 0, ?)
					ON CONFLICT(account_id, content_hash) DO NOTHING`,
				)
				.run(accountId, hash, sourceId, Date.now()).changes > 0
		)
	}

	// Keep the durable timeline date consistent with the disposable read model.
	// Change journals cover callbacks missed while Photos is unavailable.
	#refreshEffectiveTakenAt(
		database: Database,
		accountId: string,
		hashes?: Buffer[],
		advanceGeneration = true,
		trace?: (message: string) => void,
	): void {
		if (!database.inTransaction)
			return database
				.transaction(() => this.#refreshEffectiveTakenAt(database, accountId, hashes, advanceGeneration, trace))
				.immediate()
		if (hashes?.length === 0) return
		this.#readModel.refresh(database, accountId, hashes, trace)
		if (advanceGeneration) this.#advanceProjectionGeneration(database)
	}

	#prepare(database: Database, key: string, sql: string) {
		let statements = this.#preparedStatements.get(database)
		if (!statements) {
			statements = new Map()
			this.#preparedStatements.set(database, statements)
		}
		let statement = statements.get(key)
		if (!statement) {
			statement = database.prepare(sql)
			statements.set(key, statement)
		}
		return statement
	}

	#projectionGenerationMatches(database: Database) {
		return Boolean(
			(
				database
					.prepare(
						`SELECT main_state.generation = durable_state.generation AS matches
						FROM main.photos_projection_state AS main_state
						CROSS JOIN umbrel.photos_projection_state AS durable_state
						WHERE main_state.id = 1 AND durable_state.id = 1`,
					)
					.get() as {matches: number} | undefined
			)?.matches,
		)
	}

	#advanceProjectionGeneration(database: Database) {
		// WAL guarantees each database file independently, but not an attached
		// multi-database commit as a set. Advancing the same marker in both files
		// lets startup detect and repair the rare split-commit case.
		database.exec(`
			UPDATE main.photos_projection_state SET generation = generation + 1 WHERE id = 1;
			UPDATE umbrel.photos_projection_state SET generation = generation + 1 WHERE id = 1;
		`)
	}

	#synchronizeProjectionGeneration(database: Database) {
		database.exec(`
			UPDATE umbrel.photos_projection_state
			SET generation = (SELECT generation FROM main.photos_projection_state WHERE id = 1)
			WHERE id = 1;
		`)
	}

	#accessibleHashes(database: Database, accountId: string, ids: string[]) {
		const hashes = uniqueBuffers(ids.map(idToHash).filter((hash): hash is Buffer => hash !== undefined))
		if (hashes.length === 0) return []
		this.#ensureSource(database, accountId)
		this.syncPendingChanges(database)
		const placeholders = hashes.map(() => '?').join(', ')
		return (
			database
				.prepare(
					`${PHOTO_LIBRARY_CTE} SELECT DISTINCT content_hash FROM logical_items
					WHERE content_hash IN (${placeholders})`,
				)
				.all(accountId, ...hashes) as Array<{content_hash: Buffer}>
		).map(({content_hash}) => content_hash)
	}

	#withLiveCompanions(database: Database, accountId: string, hashes: Buffer[], rootKind: PhotoRootKind) {
		this.syncPendingChanges(database)
		if (hashes.length === 0) return []
		const unique = uniqueBuffers(hashes)
		const placeholders = unique.map(() => '?').join(', ')
		const companions = database
			.prepare(
				`${PHOTO_LIBRARY_CTE}
				SELECT DISTINCT selected.motion_hash FROM active_live_pairs AS selected
				WHERE selected.root_kind = ? AND selected.still_hash IN (${placeholders})
				AND NOT EXISTS (
					-- A shared motion file stays protected while any unselected still
					-- remains visible in either Photos projection.
					SELECT 1 FROM derived_live_pairs AS other
					WHERE other.motion_hash = selected.motion_hash
						AND other.still_hash NOT IN (${placeholders})
				)`,
			)
			.all(accountId, rootKind, ...unique, ...unique) as Array<{motion_hash: Buffer}>
		return uniqueBuffers([...unique, ...companions.map(({motion_hash}) => motion_hash)])
	}

	#addAlbumHash(database: Database, accountId: string, albumId: string, hash: Buffer) {
		if (!this.#albumOwner(database, accountId, albumId)) return 0
		return database
			.prepare(
				`INSERT INTO umbrel.photos_album_items(album_id, content_hash, added_by, added_at)
				VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING`,
			)
			.run(albumId, hash, accountId, Date.now()).changes
	}

	#ensureSource(database: Database, accountId: string) {
		const id = umbrelSourceId(accountId)
		if (this.#readonly) return id
		database
			.prepare(
				`INSERT INTO umbrel.photos_sources(id, account_id, type, name, scope_mode, scope_paths, created_at)
				VALUES (?, ?, 'umbrel', 'Umbrel', 'everything', '[]', ?)
				ON CONFLICT DO NOTHING`,
			)
			.run(id, accountId, Date.now())
		return id
	}

	// Whose album it is, where the account is in it: its own, or one shared with it
	#albumOwner(database: Database, accountId: string, id: string) {
		return database
			.prepare(`SELECT album.account_id FROM umbrel.photos_albums AS album WHERE album.id = ? AND ${inAlbum('album')}`)
			.pluck()
			.get(id, accountId, accountId) as string | undefined
	}
}

function filterQuery(filter: PhotoFilter): Query {
	// What is hidden is asked for, or left out, by every read of the library
	// (in Trash nothing is hidden: see library-sql.ts)
	const clauses = ['root_kind = ?', 'is_hidden = ?']
	const parameters: unknown[] = [filter.deleted ? 'trash' : 'home', Number(filter.hidden === true)]
	if (filter.kind) {
		clauses.push('kind = ?')
		parameters.push(filter.kind)
	}
	if (filter.subKind) {
		clauses.push('logical_sub_kind = ?')
		parameters.push(filter.subKind)
	}
	if (filter.favorite !== undefined) {
		clauses.push('is_favorite = ?')
		parameters.push(Number(filter.favorite))
	}
	// Without what others share with the account
	if (filter.mine) clauses.push('shared_owner_id IS NULL')
	if (filter.sourceIds?.length) {
		clauses.push(
			`EXISTS (SELECT 1 FROM authorized_locations AS source_match
			WHERE source_match.content_hash = logical_items.content_hash
				AND source_match.root_kind = logical_items.root_kind
				AND source_match.source_id IN (${filter.sourceIds.map(() => '?').join(', ')}))`,
		)
		parameters.push(...filter.sourceIds)
	}
	if (filter.albumIds?.length) {
		clauses.push(
			`EXISTS (SELECT 1 FROM umbrel.photos_album_items AS added
			JOIN umbrel.photos_albums AS album ON album.id = added.album_id
			WHERE added.content_hash = logical_items.content_hash
				AND ${inAlbum('album', 'logical_items.account_id')}
				AND ${addedItemVisible('logical_items.account_id')}
				AND added.album_id IN (${filter.albumIds.map(() => '?').join(', ')}))`,
		)
		parameters.push(...filter.albumIds)
	}
	// Each of them is in it
	for (const personId of filter.personIds ?? []) {
		clauses.push(
			`EXISTS (SELECT 1 FROM umbrel.photos_faces
			WHERE umbrel.photos_faces.account_id = logical_items.account_id
				AND umbrel.photos_faces.content_hash = logical_items.content_hash
				AND umbrel.photos_faces.person_id = ?)`,
		)
		parameters.push(personId)
	}
	if (filter.dates?.length) {
		clauses.push(`(${filter.dates.map(() => '(logical_taken_at >= ? AND logical_taken_at < ?)').join(' OR ')})`)
		for (const range of filter.dates) parameters.push(range.from, range.to)
	}
	if (filter.bounds) {
		const bounds = boundsQuery(filter.bounds)
		clauses.push(
			`EXISTS (SELECT 1 FROM media_metadata AS place
			WHERE place.content_id = logical_items.content_id AND ${bounds.sql})`,
		)
		parameters.push(...bounds.parameters)
	}
	if (filter.placeIds?.length) {
		const places = placesQuery(filter.placeIds)
		clauses.push(
			`EXISTS (SELECT 1 FROM media_metadata AS place
			WHERE place.content_id = logical_items.content_id AND ${places.sql})`,
		)
		parameters.push(...places.parameters)
	}
	const terms = searchTerms(filter.query)
	for (const term of terms) {
		if (Array.from(term).length >= 3) {
			clauses.push(
				`EXISTS (SELECT 1 FROM authorized_locations AS search_location
				WHERE search_location.content_hash = logical_items.content_hash
					AND search_location.root_kind = logical_items.root_kind AND (
					search_location.entry_id IN (
						SELECT rowid FROM entry_names_fts WHERE entry_names_fts MATCH ?
					) OR search_location.content_id IN (
						SELECT rowid FROM media_metadata_fts WHERE media_metadata_fts MATCH ?
					)
				))`,
			)
			const expression = ftsTrigramExpression(term)
			parameters.push(expression, expression)
		} else {
			clauses.push(
				`EXISTS (SELECT 1 FROM authorized_locations AS search_location
				WHERE search_location.content_hash = logical_items.content_hash
					AND search_location.root_kind = logical_items.root_kind
					AND (instr(search_location.search_name_folded, ?) > 0
						OR instr(search_location.search_text, ?) > 0))`,
			)
			const folded = foldSearchName(term)
			parameters.push(folded, folded)
		}
	}
	return {sql: clauses.join(' AND '), parameters}
}

// The words of what was typed
function searchTerms(text: string | undefined) {
	return text?.replaceAll('\0', '').normalize('NFC').trim().split(/\s+/).filter(Boolean) ?? []
}

function isSimpleFilter(filter: PhotoFilter) {
	return (
		!filter.sourceIds?.length &&
		!filter.albumIds?.length &&
		!filter.personIds?.length &&
		!filter.query?.trim() &&
		!filter.bounds &&
		!filter.placeIds?.length
	)
}

// The media_metadata rows, as `place`, inside a map stretch. One that crosses
// the antimeridian is the two stretches either side of it.
function boundsQuery({west, south, east, north}: PhotoBounds): Query {
	return {
		sql: `place.latitude BETWEEN ? AND ? AND ${
			west <= east ? 'place.longitude BETWEEN ? AND ?' : '(place.longitude >= ? OR place.longitude <= ?)'
		}`,
		parameters: [south, north, west, east],
	}
}

// The media_metadata rows, as `place`, of what was taken in any of the places
function placesQuery(ids: string[]): Query {
	const columns = ids.flatMap((id) => placeColumn(id) ?? [])
	return {
		sql: columns.length > 0 ? `(${columns.map(({column}) => `place.${column} = ?`).join(' OR ')})` : '0',
		parameters: columns.map(({value}) => value),
	}
}

function item(row: ItemRow): PhotoItem {
	return {
		id: row.id,
		kind: row.kind,
		...(row.sub_kind ? {subKind: row.sub_kind} : {}),
		takenAt: Number(row.taken_at),
		...(row.taken_at_offset_minutes === null ? {} : {takenAtOffsetMinutes: Number(row.taken_at_offset_minutes)}),
		width: Number(row.width),
		height: Number(row.height),
		...(row.duration_ms === null ? {} : {durationMs: Number(row.duration_ms)}),
		isFavorite: Boolean(row.is_favorite),
		...(row.tint === null ? {} : {tint: Number(row.tint)}),
		...(row.shared_by ? {sharedBy: row.shared_by} : {}),
	}
}

function itemDetail(
	row: ItemDetailRow,
	albums: Array<{id: string; name: string}>,
	people: PhotoItemDetail['people'],
): PhotoItemDetail {
	const exifFields = {
		...(row.camera_make ? {make: row.camera_make} : {}),
		...(row.camera_model ? {model: row.camera_model} : {}),
		...(row.lens ? {lens: row.lens} : {}),
		...(row.focal_length ? {focalLength: row.focal_length} : {}),
		...(row.aperture ? {aperture: row.aperture} : {}),
		...(row.exposure ? {exposure: row.exposure} : {}),
		...(row.iso === null ? {} : {iso: Number(row.iso)}),
		...(row.user_comment ? {userComment: row.user_comment} : {}),
	}
	const exif = Object.keys(exifFields).length > 0 ? exifFields : undefined
	return {
		...item(row),
		fileName: row.file_name,
		sizeBytes: Number(row.size_bytes),
		source: {
			id: row.source_id,
			name: row.source_name ?? '',
			type: row.source_type,
			...(row.shared_by ? {accountId: row.shared_by} : {}),
		},
		// Where its owner keeps what they share is theirs to know
		...(row.root_virtual_path === null || row.relative_path === null
			? {}
			: {path: joinVirtualPath(row.root_virtual_path, row.relative_path)}),
		createdAt: Number(row.created_at),
		importedAt: Number(row.imported_at),
		...(exif ? {exif} : {}),
		...(row.latitude === null || row.longitude === null
			? {}
			: {
					location: {
						lat: Number(row.latitude),
						lng: Number(row.longitude),
						...(row.altitude === null ? {} : {altitude: Number(row.altitude)}),
					},
				}),
		albums,
		people,
	}
}

function encodeCursor(takenAt: number, id: string) {
	return Buffer.from(JSON.stringify([takenAt, id])).toString('base64url')
}

function decodeCursor(cursor: string) {
	try {
		const value = JSON.parse(Buffer.from(cursor, 'base64url').toString()) as unknown
		if (
			!Array.isArray(value) ||
			value.length !== 2 ||
			typeof value[0] !== 'number' ||
			typeof value[1] !== 'string' ||
			!HASH_PATTERN.test(value[1])
		) {
			throw new TypeError('Invalid Photos cursor')
		}
		return {takenAt: value[0], id: value[1]}
	} catch {
		throw new TypeError('Invalid Photos cursor')
	}
}

function sharedFileOwner(row: {
	shared_owner_id: string | null
	inode: string | null
	size: number | null
	modified_ns: string | null
	ctime_ns: string | null
}): ResolvedItem['owner'] {
	if (row.shared_owner_id === null) return
	if (row.inode === null || row.size === null || row.modified_ns === null || row.ctime_ns === null) return
	return {
		accountId: row.shared_owner_id,
		revision: {inode: row.inode, size: Number(row.size), modifiedNs: row.modified_ns, ctimeNs: row.ctime_ns},
	}
}

function parseStringArray(value: string | null) {
	try {
		const parsed = JSON.parse(value ?? '[]') as unknown
		return Array.isArray(parsed) && parsed.every((item) => typeof item === 'string') ? parsed : []
	} catch {
		return []
	}
}

function umbrelSourceId(accountId: string) {
	return `umbrel:${accountId}`
}

function joinVirtualPath(root: string, relativePath: string) {
	return relativePath ? `${root}/${relativePath}` : root
}

function isPhotoRootKind(kind: string): kind is PhotoRootKind {
	return kind === 'home' || kind === 'trash'
}

function idToHash(id: string): Buffer | undefined {
	return HASH_PATTERN.test(id) ? Buffer.from(id, 'hex') : undefined
}

function hashToId(hash: Buffer) {
	return hash.toString('hex')
}

function uniqueBuffers(values: Buffer[]) {
	return [...new Map(values.map((value) => [hashToId(value), value])).values()]
}

// A small set of reusable placeholder counts keeps the prepared-statement cache
// bounded. NULL padding is discarded by requested_hashes in the targeted CTE.
function targetedHashes(hashes: Buffer[]) {
	if (hashes.length === 0) return
	let capacity = 1
	while (capacity < hashes.length) capacity *= 2
	return {
		capacity,
		parameters: [...hashes, ...Array<null>(capacity - hashes.length).fill(null)],
	}
}

function hashBatches(hashes: Buffer[]) {
	const batches: Buffer[][] = []
	for (let offset = 0; offset < hashes.length; offset += TARGETED_HASH_BATCH_SIZE) {
		batches.push(hashes.slice(offset, offset + TARGETED_HASH_BATCH_SIZE))
	}
	return batches
}

function ftsTrigramExpression(term: string) {
	const characters = Array.from(term)
	const trigrams = new Set<string>()
	for (let index = 0; index <= characters.length - 3; index++) {
		trigrams.add(characters.slice(index, index + 3).join(''))
	}
	return [...trigrams].map((value) => `"${value.replaceAll('"', '""')}"`).join(' AND ')
}
