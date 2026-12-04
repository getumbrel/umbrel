import {existsSync} from 'node:fs'

import type BetterSqlite3 from 'better-sqlite3'

import {
	photosReadModelDirtySchema,
	photosReadModelDirtySharesSchema,
	photosReadModelDurableTriggers,
	photosSharingDurableTriggers,
} from './read-model-schema.ts'

export const PHOTOS_SCHEMA_VERSION = 16
export const PHOTOS_MIGRATION_MODULE = 'photos'

export class UnsupportedPhotosSchemaError extends Error {}

// Someone's faces from the clearest (see people.ts)
const FACES_BY_CLARITY = `CREATE INDEX IF NOT EXISTS photos_faces_by_clarity
	ON photos_faces(person_id, clarity DESC) WHERE person_id IS NOT NULL`

// What the models found is in a file of its own (see
// ../files/embeddings-store.ts), which the faces placed before v13 are
// described from where there is one
export function migratePhotos(database: BetterSqlite3.Database, embeddingsDatabasePath?: string) {
	database.pragma('journal_mode = WAL')
	database.pragma('foreign_keys = ON')
	// Resolves to the version there was
	const migrate = database.transaction(() => {
		database.exec(`
			CREATE TABLE IF NOT EXISTS schema_migrations (
				module TEXT NOT NULL,
				version INTEGER NOT NULL,
				applied_at INTEGER NOT NULL,
				PRIMARY KEY(module, version)
			);`)
		const version = Number(
			(
				database
					.prepare('SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations WHERE module = ?')
					.get(PHOTOS_MIGRATION_MODULE) as {
					version: number
				}
			).version,
		)
		if (version > PHOTOS_SCHEMA_VERSION) {
			throw new UnsupportedPhotosSchemaError(
				`Unsupported Photos schema v${version}; expected at most v${PHOTOS_SCHEMA_VERSION}`,
			)
		}
		if (version === PHOTOS_SCHEMA_VERSION) return version
		if (version < 1) {
			database.exec(`
			CREATE TABLE photos_sources (
				id TEXT PRIMARY KEY,
				account_id TEXT NOT NULL,
				type TEXT NOT NULL CHECK (type IN ('umbrel', 'iphone')),
				name TEXT NOT NULL,
				scope_mode TEXT CHECK (scope_mode IN ('everything', 'everything-except', 'only')),
				scope_paths TEXT,
				last_import_at INTEGER,
				created_at INTEGER NOT NULL
			);
			CREATE UNIQUE INDEX photos_sources_one_umbrel_per_account
				ON photos_sources(account_id) WHERE type = 'umbrel';

			CREATE TABLE photos_content_state (
				account_id TEXT NOT NULL,
				content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
				source_id TEXT NOT NULL REFERENCES photos_sources(id) ON DELETE RESTRICT,
				is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
				imported_at INTEGER NOT NULL,
				source_created_at INTEGER,
				PRIMARY KEY(account_id, content_hash)
			) WITHOUT ROWID;
			CREATE INDEX photos_content_state_by_account
				ON photos_content_state(account_id, is_favorite, content_hash);

			CREATE TABLE photos_albums (
				id TEXT PRIMARY KEY,
				account_id TEXT NOT NULL,
				name TEXT NOT NULL,
				cover_content_hash BLOB CHECK (cover_content_hash IS NULL OR length(cover_content_hash) = 32),
				created_at INTEGER NOT NULL
			);
			CREATE INDEX photos_albums_by_account ON photos_albums(account_id, created_at, id);

			CREATE TABLE photos_album_items (
				album_id TEXT NOT NULL REFERENCES photos_albums(id) ON DELETE CASCADE,
				content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
				added_at INTEGER NOT NULL,
				PRIMARY KEY(album_id, content_hash)
			) WITHOUT ROWID;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 1, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (
			version < 3 &&
			(database.prepare("PRAGMA table_info('photos_content_state')").all() as Array<{name: string}>).some(
				({name}) => name === 'deleted_at',
			)
		) {
			// v1 represented Photos deletion as durable metadata while leaving the
			// original file in Home. Trash is now the source of truth, so retain the
			// unrelated per-content state and discard the obsolete tombstones.
			database.exec(`
				DROP TABLE IF EXISTS photos_deletion_targets;
				DROP INDEX photos_content_state_by_account;
				CREATE TABLE photos_content_state_v3 (
					account_id TEXT NOT NULL,
					content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
					source_id TEXT NOT NULL REFERENCES photos_sources(id) ON DELETE RESTRICT,
					is_favorite INTEGER NOT NULL DEFAULT 0 CHECK (is_favorite IN (0, 1)),
					imported_at INTEGER NOT NULL,
					source_created_at INTEGER,
					PRIMARY KEY(account_id, content_hash)
				) WITHOUT ROWID;
				INSERT INTO photos_content_state_v3(
					account_id, content_hash, source_id, is_favorite, imported_at, source_created_at
				)
					SELECT account_id, content_hash, source_id, is_favorite, imported_at, NULL
					FROM photos_content_state;
				DROP TABLE photos_content_state;
				ALTER TABLE photos_content_state_v3 RENAME TO photos_content_state;
				CREATE INDEX photos_content_state_by_account
					ON photos_content_state(account_id, is_favorite, content_hash);
			`)
		}
		if (version < 4) {
			database.exec(`
				CREATE TABLE IF NOT EXISTS photos_source_resources (
					account_id TEXT NOT NULL,
					source_id TEXT NOT NULL REFERENCES photos_sources(id) ON DELETE CASCADE,
					resource_key TEXT NOT NULL CHECK (
						length(resource_key) = 64 AND resource_key = lower(resource_key)
						AND resource_key NOT GLOB '*[^0-9a-f]*'
					),
					content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
					original_filename TEXT,
					PRIMARY KEY(account_id, source_id, resource_key)
				) WITHOUT ROWID;
				CREATE INDEX IF NOT EXISTS photos_source_resources_by_content
					ON photos_source_resources(account_id, content_hash, source_id);
			`)
		}
		if (version < 2) {
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 2, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 3) {
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 3, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 4) {
			// Live Photo pairs are a projection of disposable file-index metadata.
			// Removing the durable cache prevents stale pair rows from surviving an
			// index rebuild; listing and file operations now derive pairs on demand.
			database.exec(`
				DROP INDEX IF EXISTS photos_live_pairs_by_motion;
				DROP TABLE IF EXISTS photos_live_pairs;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 4, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 5) {
			const contentStateColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_content_state')").all() as Array<{name: string}>).map(
					({name}) => name,
				),
			)
			if (!contentStateColumns.has('source_created_at')) {
				database.exec('ALTER TABLE photos_content_state ADD COLUMN source_created_at INTEGER')
			}

			const sourceResourceColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_source_resources')").all() as Array<{name: string}>).map(
					({name}) => name,
				),
			)
			if (!sourceResourceColumns.has('original_filename')) {
				database.exec('ALTER TABLE photos_source_resources ADD COLUMN original_filename TEXT')
			}

			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 5, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 6) {
			const contentStateColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_content_state')").all() as Array<{name: string}>).map(
					({name}) => name,
				),
			)
			if (!contentStateColumns.has('effective_taken_at')) {
				database.exec(`
					ALTER TABLE photos_content_state ADD COLUMN effective_taken_at INTEGER;
					UPDATE photos_content_state SET effective_taken_at = -8640000000000000;
				`)
			}
			database.exec(`
				CREATE INDEX IF NOT EXISTS photos_content_state_by_effective_taken_at
					ON photos_content_state(account_id, effective_taken_at DESC, content_hash)
					WHERE effective_taken_at IS NOT NULL;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 6, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 7) {
			database.exec(`
				CREATE TABLE IF NOT EXISTS photos_projection_state (
					id INTEGER PRIMARY KEY CHECK (id = 1),
					generation INTEGER NOT NULL
				);
				INSERT INTO photos_projection_state(id, generation) VALUES (1, 0)
					ON CONFLICT(id) DO NOTHING;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 7, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 8) {
			database.exec(photosReadModelDirtySchema + photosReadModelDurableTriggers({hidden: false}))
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 8, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 9) {
			// Source names are read from their authoritative row by item details.
			// Renaming a device does not change library membership or Live Photo pairs.
			database.exec('DROP TRIGGER IF EXISTS photos_read_model_photos_sources_update')
			database.exec(photosReadModelDurableTriggers({hidden: false}))
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 9, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 10) {
			// Phone sources stay type 'iphone', Android phones included: allowing another type
			// means rebuilding photos_sources, which other tables reference, and foreign keys
			// stay enforced inside this transaction. The platform the phone's app reported
			// tells them apart, and changing it refreshes the read model's source types.
			const sourceColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_sources')").all() as Array<{name: string}>).map(({name}) => name),
			)
			if (!sourceColumns.has('platform')) database.exec('ALTER TABLE photos_sources ADD COLUMN platform TEXT')
			database.exec('DROP TRIGGER IF EXISTS photos_read_model_photos_sources_update')
			database.exec(photosReadModelDurableTriggers({hidden: false}))
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 10, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 11) {
			// A receipt can name the PhotoKit asset it came from, so a new or
			// restored phone that continues this backup on the same iCloud Photos
			// library can claim it without uploading.
			const sourceResourceColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_source_resources')").all() as Array<{name: string}>).map(
					({name}) => name,
				),
			)
			if (!sourceResourceColumns.has('cloud_identifier')) {
				database.exec('ALTER TABLE photos_source_resources ADD COLUMN cloud_identifier TEXT')
			}
			if (!sourceResourceColumns.has('resource_role')) {
				database.exec('ALTER TABLE photos_source_resources ADD COLUMN resource_role TEXT')
			}
			database.exec(`
				CREATE INDEX IF NOT EXISTS photos_source_resources_by_cloud_identifier
					ON photos_source_resources(account_id, cloud_identifier, resource_role)
					WHERE cloud_identifier IS NOT NULL;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 11, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 12) {
			// People (see people.ts): who each face found in an account's library
			// belongs to, which is nobody for a face too poor to tell or one the
			// user took off someone, and what the user has said of each person.
			// The faces themselves are not here but with what the models made of
			// everything else, kept by content hash and their place among the
			// content's faces.
			database.exec(`
				CREATE TABLE IF NOT EXISTS photos_people (
					id TEXT PRIMARY KEY,
					account_id TEXT NOT NULL,
					name TEXT,
					is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1)),
					cover_content_hash BLOB CHECK (cover_content_hash IS NULL OR length(cover_content_hash) = 32),
					created_at INTEGER NOT NULL
				);
				CREATE INDEX IF NOT EXISTS photos_people_by_account ON photos_people(account_id);

				CREATE TABLE IF NOT EXISTS photos_faces (
					account_id TEXT NOT NULL,
					content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
					face INTEGER NOT NULL,
					person_id TEXT REFERENCES photos_people(id) ON DELETE SET NULL,
					PRIMARY KEY(account_id, content_hash, face)
				) WITHOUT ROWID;
				CREATE INDEX IF NOT EXISTS photos_faces_by_person ON photos_faces(person_id, content_hash) WHERE person_id IS NOT NULL;

				-- "No, that isn't them" to a suggestion that two people are one
				CREATE TABLE IF NOT EXISTS photos_people_dismissed (
					person_id TEXT NOT NULL REFERENCES photos_people(id) ON DELETE CASCADE,
					candidate_id TEXT NOT NULL REFERENCES photos_people(id) ON DELETE CASCADE,
					PRIMARY KEY(person_id, candidate_id)
				) WITHOUT ROWID;
			`)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 12, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 13) {
			// How clear each face is and, for one in a video, when in it: what
			// choosing someone's clearest faces and telling who is in a frame
			// together go by, kept here so neither reads the faces themselves
			// (see people.ts). Faces already placed are given theirs once this is
			// done (describePlacedFaces).
			const faceColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_faces')").all() as Array<{name: string}>).map(({name}) => name),
			)
			if (!faceColumns.has('clarity')) database.exec('ALTER TABLE photos_faces ADD COLUMN clarity REAL')
			if (!faceColumns.has('at_ms')) database.exec('ALTER TABLE photos_faces ADD COLUMN at_ms INTEGER')
			database.exec(FACES_BY_CLARITY)
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 13, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 14) {
			// Sharing between accounts. An album is shared with the accounts that
			// have a row here, never its owner; a library with the accounts its
			// owner has a row for. Every account with access has a row of its own,
			// so leaving is deleting it, and an album shared with everyone is one
			// that each new account is given a row for (see addAccount in
			// repository.ts).
			//
			// An album keeps who added each photo, since a photo stays in it only
			// while the one who added it can still see it, and two people can add
			// the same one. What was in albums until now, their owners added.
			const columns = (table: string) =>
				new Set(
					(database.prepare(`PRAGMA table_info('${table}')`).all() as Array<{name: string}>).map(({name}) => name),
				)
			database.exec(`
				CREATE TABLE IF NOT EXISTS photos_album_members (
					album_id TEXT NOT NULL REFERENCES photos_albums(id) ON DELETE CASCADE,
					account_id TEXT NOT NULL,
					added_at INTEGER NOT NULL,
					PRIMARY KEY(album_id, account_id)
				) WITHOUT ROWID;
				CREATE INDEX IF NOT EXISTS photos_album_members_by_account ON photos_album_members(account_id, album_id);

				CREATE TABLE IF NOT EXISTS photos_library_shares (
					owner_id TEXT NOT NULL,
					account_id TEXT NOT NULL CHECK (account_id <> owner_id),
					created_at INTEGER NOT NULL,
					PRIMARY KEY(owner_id, account_id)
				) WITHOUT ROWID;
				CREATE INDEX IF NOT EXISTS photos_library_shares_by_account ON photos_library_shares(account_id, owner_id);
			`)
			const albumColumns = columns('photos_albums')
			if (albumColumns.size > 0 && !albumColumns.has('shared_with_everyone')) {
				database.exec(`ALTER TABLE photos_albums ADD COLUMN shared_with_everyone INTEGER NOT NULL DEFAULT 0
					CHECK (shared_with_everyone IN (0, 1))`)
			}
			const itemColumns = columns('photos_album_items')
			if (itemColumns.size > 0 && !itemColumns.has('added_by')) {
				database.exec(`
					CREATE TABLE photos_album_items_added (
						album_id TEXT NOT NULL REFERENCES photos_albums(id) ON DELETE CASCADE,
						content_hash BLOB NOT NULL CHECK (length(content_hash) = 32),
						added_by TEXT NOT NULL,
						added_at INTEGER NOT NULL,
						PRIMARY KEY(album_id, content_hash, added_by)
					) WITHOUT ROWID;
					INSERT INTO photos_album_items_added(album_id, content_hash, added_by, added_at)
					SELECT item.album_id, item.content_hash, album.account_id, item.added_at
					FROM photos_album_items AS item JOIN photos_albums AS album ON album.id = item.album_id;
					DROP TABLE photos_album_items;
					ALTER TABLE photos_album_items_added RENAME TO photos_album_items;
					-- Everything someone added that others may see through it (see
					-- PhotosReadModel.refreshShared)
					CREATE INDEX photos_album_items_by_content ON photos_album_items(content_hash, added_by, album_id);
				`)
			}
			database.exec(photosReadModelDirtySharesSchema)
			if (columns('photos_album_items').has('added_by')) database.exec(photosSharingDurableTriggers())
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 14, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 15) {
			// Hidden: what the user has taken out of the library behind their
			// password, kept with favorites by account and content hash. The read
			// model is told of a change to it like any other library state.
			const contentStateColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_content_state')").all() as Array<{name: string}>).map(
					({name}) => name,
				),
			)
			if (!contentStateColumns.has('is_hidden')) {
				database.exec(
					'ALTER TABLE photos_content_state ADD COLUMN is_hidden INTEGER NOT NULL DEFAULT 0 CHECK (is_hidden IN (0, 1))',
				)
			}
			database.exec('DROP TRIGGER IF EXISTS photos_read_model_photos_content_state_update')
			database.exec(photosReadModelDurableTriggers())
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 15, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		if (version < 16) {
			// Someone whose photos are kept in Hidden, the ones still to come too
			// (see people.ts)
			const peopleColumns = new Set(
				(database.prepare("PRAGMA table_info('photos_people')").all() as Array<{name: string}>).map(({name}) => name),
			)
			if (!peopleColumns.has('hides_photos')) {
				database.exec(
					'ALTER TABLE photos_people ADD COLUMN hides_photos INTEGER NOT NULL DEFAULT 0 CHECK (hides_photos IN (0, 1))',
				)
			}
			database
				.prepare('INSERT INTO schema_migrations(module, version, applied_at) VALUES (?, 16, ?)')
				.run(PHOTOS_MIGRATION_MODULE, Date.now())
		}
		return version
	})
	if (migrate.immediate() < 13 && embeddingsDatabasePath) describePlacedFaces(database, embeddingsDatabasePath)
	return PHOTOS_SCHEMA_VERSION
}

// Gives the faces placed before v13 what it keeps beside them, from the
// faces, which are read once through in the order they are kept: every one
// is 2 KB, and going to each by its content is a seek each where they are on
// hard drives.
//
// Not part of the migration, and nothing here keeps Photos shut. A file of
// faces that is missing, is not a database, or can't be read part of the way
// through (which undoes the whole of the transaction it is read in) leaves
// them to be given theirs as faces are placed, a few contents at a time
// (PeopleAssigner in people.ts). Until then they are nobody's cover.
function describePlacedFaces(database: BetterSqlite3.Database, embeddingsDatabasePath: string) {
	if (!existsSync(embeddingsDatabasePath)) return
	let attached = false
	try {
		const accountIds = database.prepare('SELECT DISTINCT account_id FROM photos_faces').pluck().all() as string[]
		if (accountIds.length === 0) return
		database.prepare('ATTACH DATABASE ? AS embeddings').run(embeddingsDatabasePath)
		attached = true
		if (!database.prepare("SELECT 1 FROM embeddings.sqlite_master WHERE name = 'faces'").get()) return
		const read = database.prepare(
			`SELECT id, hash, face, score * width * height AS clarity, at_ms AS atMs FROM embeddings.faces
			WHERE id > ? ORDER BY id LIMIT 10000`,
		)
		const update = database.prepare(
			'UPDATE photos_faces SET clarity = ?, at_ms = ? WHERE account_id = ? AND content_hash = ? AND face = ?',
		)
		// One write: in one for every 10,000 faces it took three times as long.
		// And the index made again at the end of it, which is one sort where
		// keeping it up was a seek for every face.
		database.transaction(() => {
			database.exec('DROP INDEX IF EXISTS photos_faces_by_clarity')
			for (let after = 0; ; ) {
				const faces = read.all(after) as Array<{
					id: number
					hash: Buffer
					face: number
					clarity: number
					atMs: number | null
				}>
				if (faces.length === 0) break
				for (const {hash, face, clarity, atMs} of faces) {
					for (const accountId of accountIds) update.run(clarity, atMs, accountId, hash, face)
				}
				after = faces.at(-1)!.id
			}
			database.exec(FACES_BY_CLARITY)
		})()
	} catch {
		// They wait
	} finally {
		if (attached) {
			try {
				database.exec('DETACH DATABASE embeddings')
			} catch {}
		}
	}
}
