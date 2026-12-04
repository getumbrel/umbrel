import nodePath from 'node:path'

import BetterSqlite3 from 'better-sqlite3'
import fse from 'fs-extra'
import {afterAll, expect, test} from 'vitest'

import EmbeddingsStore from '../files/embeddings-store.ts'
import {fileIndexMigrations, migrateFileIndex} from '../files/file-index/migrations.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'

import {
	migratePhotos,
	PHOTOS_MIGRATION_MODULE,
	PHOTOS_SCHEMA_VERSION,
	UnsupportedPhotosSchemaError,
} from './migrations.ts'

const temporary = temporaryDirectory()
afterAll(() => temporary.destroyRoot())

test('creates and idempotently migrates the durable Photos schema', () => {
	const database = new BetterSqlite3(':memory:')
	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database
			.prepare('PRAGMA table_info(photos_content_state)')
			.all()
			.map((column: any) => column.name),
	).toStrictEqual([
		'account_id',
		'content_hash',
		'source_id',
		'is_favorite',
		'imported_at',
		'source_created_at',
		'effective_taken_at',
		'is_hidden',
	])
	expect(
		database.prepare("SELECT name FROM sqlite_schema WHERE name = 'photos_deletion_targets'").get(),
	).toBeUndefined()
	expect(
		database.prepare('SELECT module, version FROM schema_migrations ORDER BY module, version').all(),
	).toStrictEqual([
		{module: PHOTOS_MIGRATION_MODULE, version: 1},
		{module: PHOTOS_MIGRATION_MODULE, version: 2},
		{module: PHOTOS_MIGRATION_MODULE, version: 3},
		{module: PHOTOS_MIGRATION_MODULE, version: 4},
		{module: PHOTOS_MIGRATION_MODULE, version: 5},
		{module: PHOTOS_MIGRATION_MODULE, version: 6},
		{module: PHOTOS_MIGRATION_MODULE, version: 7},
		{module: PHOTOS_MIGRATION_MODULE, version: 8},
		{module: PHOTOS_MIGRATION_MODULE, version: 9},
		{module: PHOTOS_MIGRATION_MODULE, version: 10},
		{module: PHOTOS_MIGRATION_MODULE, version: 11},
		{module: PHOTOS_MIGRATION_MODULE, version: 12},
		{module: PHOTOS_MIGRATION_MODULE, version: 13},
		{module: PHOTOS_MIGRATION_MODULE, version: 14},
		{module: PHOTOS_MIGRATION_MODULE, version: 15},
		{module: PHOTOS_MIGRATION_MODULE, version: 16},
	])
	expect(
		database
			.prepare("SELECT name FROM sqlite_schema WHERE type IN ('table', 'index') AND name LIKE 'photos_%' ORDER BY name")
			.all(),
	).toStrictEqual([
		{name: 'photos_album_items'},
		{name: 'photos_album_items_by_content'},
		{name: 'photos_album_members'},
		{name: 'photos_album_members_by_account'},
		{name: 'photos_albums'},
		{name: 'photos_albums_by_account'},
		{name: 'photos_content_state'},
		{name: 'photos_content_state_by_account'},
		{name: 'photos_content_state_by_effective_taken_at'},
		{name: 'photos_faces'},
		{name: 'photos_faces_by_clarity'},
		{name: 'photos_faces_by_person'},
		{name: 'photos_library_shares'},
		{name: 'photos_library_shares_by_account'},
		{name: 'photos_people'},
		{name: 'photos_people_by_account'},
		{name: 'photos_people_dismissed'},
		{name: 'photos_projection_state'},
		{name: 'photos_read_model_dirty_accounts'},
		{name: 'photos_read_model_dirty_contents'},
		{name: 'photos_read_model_dirty_shares'},
		{name: 'photos_source_resources'},
		{name: 'photos_source_resources_by_cloud_identifier'},
		{name: 'photos_source_resources_by_content'},
		{name: 'photos_sources'},
		{name: 'photos_sources_one_umbrel_per_account'},
	])
	const timelinePlan = database
		.prepare(
			`EXPLAIN QUERY PLAN SELECT content_hash FROM photos_content_state
			INDEXED BY photos_content_state_by_effective_taken_at
			WHERE account_id = ? AND effective_taken_at IS NOT NULL
			ORDER BY effective_taken_at DESC, content_hash LIMIT ?`,
		)
		.all('alice', 201) as Array<{detail: string}>
	expect(timelinePlan.some(({detail}) => detail.includes('photos_content_state_by_effective_taken_at'))).toBe(true)
	expect(timelinePlan.some(({detail}) => detail.includes('USE TEMP B-TREE FOR ORDER BY'))).toBe(false)
	expect(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'items'").get()).toBeUndefined()
	database.close()
})

test('stores durable Photos state and album membership by 32-byte content hash', () => {
	const database = new BetterSqlite3(':memory:')
	migratePhotos(database)
	const hash = Buffer.alloc(32, 0xab)
	database
		.prepare(
			"INSERT INTO photos_sources(id, account_id, type, name, created_at) VALUES ('source', 'alice', 'umbrel', 'Umbrel', 1)",
		)
		.run()
	database
		.prepare(
			`INSERT INTO photos_content_state(account_id, content_hash, source_id, is_favorite, imported_at)
			VALUES ('alice', ?, 'source', 1, 2)`,
		)
		.run(hash)
	database
		.prepare(
			"INSERT INTO photos_albums(id, account_id, name, cover_content_hash, created_at) VALUES ('album', 'alice', 'Kept', ?, 4)",
		)
		.run(hash)
	database
		.prepare(
			"INSERT INTO photos_album_items(album_id, content_hash, added_by, added_at) VALUES ('album', ?, 'alice', 5)",
		)
		.run(hash)
	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database.prepare('SELECT is_favorite, imported_at FROM photos_content_state WHERE content_hash = ?').get(hash),
	).toStrictEqual({is_favorite: 1, imported_at: 2})
	expect(
		database.prepare('SELECT album_id, hex(content_hash) AS content_hash FROM photos_album_items').all(),
	).toStrictEqual([{album_id: 'album', content_hash: hash.toString('hex').toUpperCase()}])
	database.close()
})

test('adds crash-recovery projection state to an existing v6 database', () => {
	const database = new BetterSqlite3(':memory:')
	migratePhotos(database)
	database.prepare("DELETE FROM schema_migrations WHERE module = 'photos' AND version >= 7").run()
	database.exec('DROP TABLE photos_projection_state')

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(database.prepare('SELECT id, generation FROM photos_projection_state').get()).toStrictEqual({
		id: 1,
		generation: 0,
	})
	database.close()
})

test('migrates v1 state while discarding obsolete deletion markers', () => {
	const database = new BetterSqlite3(':memory:')
	const hash = Buffer.alloc(32, 0xcd)
	database.exec(`
		PRAGMA foreign_keys = ON;
		CREATE TABLE schema_migrations(
			module TEXT NOT NULL,
			version INTEGER NOT NULL,
			applied_at INTEGER NOT NULL,
			PRIMARY KEY(module, version)
		);
		INSERT INTO schema_migrations VALUES ('photos', 1, 1);
		CREATE TABLE photos_sources(
			id TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			type TEXT NOT NULL,
			name TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		INSERT INTO photos_sources VALUES ('source', 'alice', 'umbrel', 'Umbrel', 1);
		CREATE TABLE photos_content_state(
			account_id TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			source_id TEXT NOT NULL REFERENCES photos_sources(id),
			is_favorite INTEGER NOT NULL,
			deleted_at INTEGER,
			imported_at INTEGER NOT NULL,
			PRIMARY KEY(account_id, content_hash)
		) WITHOUT ROWID;
		CREATE INDEX photos_content_state_by_account
			ON photos_content_state(account_id, is_favorite, deleted_at, content_hash);
		CREATE TABLE photos_deletion_targets(
			account_id TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			virtual_path TEXT NOT NULL,
			PRIMARY KEY(account_id, content_hash, virtual_path),
			FOREIGN KEY(account_id, content_hash)
				REFERENCES photos_content_state(account_id, content_hash) ON DELETE CASCADE
		) WITHOUT ROWID;
	`)
	database
		.prepare(
			`INSERT INTO photos_content_state(account_id, content_hash, source_id, is_favorite, deleted_at, imported_at)
			VALUES ('alice', ?, 'source', 1, 123, 2)`,
		)
		.run(hash)
	database.prepare("INSERT INTO photos_deletion_targets VALUES ('alice', ?, '/Home/photo.jpg')").run(hash)

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(database.prepare('PRAGMA table_info(photos_content_state)').all()).not.toEqual(
		expect.arrayContaining([expect.objectContaining({name: 'deleted_at'})]),
	)
	expect(
		database.prepare("SELECT name FROM sqlite_schema WHERE name = 'photos_deletion_targets'").get(),
	).toBeUndefined()
	expect(
		database
			.prepare('SELECT source_id, is_favorite, imported_at FROM photos_content_state WHERE content_hash = ?')
			.get(hash),
	).toStrictEqual({source_id: 'source', is_favorite: 1, imported_at: 2})
	database.close()
})

test('migrates v3 by discarding derived Live Photo pairs without touching backup identity', () => {
	const database = new BetterSqlite3(':memory:')
	const hash = Buffer.alloc(32, 1)
	database.exec(`
		CREATE TABLE schema_migrations(
			module TEXT NOT NULL,
			version INTEGER NOT NULL,
			applied_at INTEGER NOT NULL,
			PRIMARY KEY(module, version)
		);
		INSERT INTO schema_migrations VALUES ('photos', 1, 1), ('photos', 2, 2), ('photos', 3, 3);
		CREATE TABLE photos_sources(
			id TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			type TEXT NOT NULL,
			name TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		INSERT INTO photos_sources VALUES ('source', 'alice', 'iphone', 'Phone', 1);
		CREATE TABLE photos_content_state(
			account_id TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			source_id TEXT NOT NULL REFERENCES photos_sources(id),
			is_favorite INTEGER NOT NULL,
			imported_at INTEGER NOT NULL,
			PRIMARY KEY(account_id, content_hash)
		) WITHOUT ROWID;
		CREATE TABLE photos_source_resources(
			account_id TEXT NOT NULL,
			source_id TEXT NOT NULL REFERENCES photos_sources(id) ON DELETE CASCADE,
			resource_key TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			PRIMARY KEY(account_id, source_id, resource_key)
		) WITHOUT ROWID;
		CREATE TABLE photos_live_pairs(
			account_id TEXT NOT NULL,
			still_hash BLOB NOT NULL,
			motion_hash BLOB NOT NULL,
			updated_at INTEGER NOT NULL,
			PRIMARY KEY(account_id, still_hash)
		) WITHOUT ROWID;
		CREATE INDEX photos_live_pairs_by_motion ON photos_live_pairs(account_id, motion_hash);
	`)
	database.prepare("INSERT INTO photos_source_resources VALUES ('alice', 'source', ?, ?)").run('a'.repeat(64), hash)
	database.prepare("INSERT INTO photos_live_pairs VALUES ('alice', ?, ?, 3)").run(hash, Buffer.alloc(32, 2))

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'photos_live_pairs'").get()).toBeUndefined()
	expect(database.prepare("SELECT id, account_id, name FROM photos_sources WHERE id = 'source'").get()).toStrictEqual({
		id: 'source',
		account_id: 'alice',
		name: 'Phone',
	})
	expect(
		database.prepare('SELECT source_id, resource_key, content_hash FROM photos_source_resources').get(),
	).toStrictEqual({source_id: 'source', resource_key: 'a'.repeat(64), content_hash: hash})
	expect(
		database.prepare("SELECT version FROM schema_migrations WHERE module = 'photos' ORDER BY version").all(),
	).toStrictEqual([
		{version: 1},
		{version: 2},
		{version: 3},
		{version: 4},
		{version: 5},
		{version: 6},
		{version: 7},
		{version: 8},
		{version: 9},
		{version: 10},
		{version: 11},
		{version: 12},
		{version: 13},
		{version: 14},
		{version: 15},
		{version: 16},
	])
	expect(
		database
			.prepare('PRAGMA table_info(photos_source_resources)')
			.all()
			.map((column: any) => column.name),
	).toStrictEqual([
		'account_id',
		'source_id',
		'resource_key',
		'content_hash',
		'original_filename',
		'cloud_identifier',
		'resource_role',
	])
	database.close()
})

test('migrates staging v4 by adding managed backup presentation metadata', () => {
	const database = new BetterSqlite3(':memory:')
	const hash = Buffer.alloc(32, 2)
	database.exec(`
		CREATE TABLE schema_migrations(
			module TEXT NOT NULL,
			version INTEGER NOT NULL,
			applied_at INTEGER NOT NULL,
			PRIMARY KEY(module, version)
		);
		INSERT INTO schema_migrations VALUES
			('photos', 1, 1), ('photos', 2, 2), ('photos', 3, 3), ('photos', 4, 4);
		CREATE TABLE photos_sources(
			id TEXT PRIMARY KEY,
			account_id TEXT NOT NULL,
			type TEXT NOT NULL,
			name TEXT NOT NULL,
			created_at INTEGER NOT NULL
		);
		INSERT INTO photos_sources VALUES ('source', 'alice', 'iphone', 'Phone', 1);
		CREATE TABLE photos_content_state(
			account_id TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			source_id TEXT NOT NULL REFERENCES photos_sources(id),
			is_favorite INTEGER NOT NULL,
			imported_at INTEGER NOT NULL,
			PRIMARY KEY(account_id, content_hash)
		) WITHOUT ROWID;
		CREATE TABLE photos_source_resources(
			account_id TEXT NOT NULL,
			source_id TEXT NOT NULL REFERENCES photos_sources(id) ON DELETE CASCADE,
			resource_key TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			PRIMARY KEY(account_id, source_id, resource_key)
		) WITHOUT ROWID;
	`)
	database.prepare("INSERT INTO photos_content_state VALUES ('alice', ?, 'source', 1, 2)").run(hash)
	database.prepare("INSERT INTO photos_source_resources VALUES ('alice', 'source', ?, ?)").run('b'.repeat(64), hash)

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database
			.prepare('PRAGMA table_info(photos_content_state)')
			.all()
			.map((column: any) => column.name),
	).toStrictEqual([
		'account_id',
		'content_hash',
		'source_id',
		'is_favorite',
		'imported_at',
		'source_created_at',
		'effective_taken_at',
		'is_hidden',
	])
	expect(
		database
			.prepare('PRAGMA table_info(photos_source_resources)')
			.all()
			.map((column: any) => column.name),
	).toStrictEqual([
		'account_id',
		'source_id',
		'resource_key',
		'content_hash',
		'original_filename',
		'cloud_identifier',
		'resource_role',
	])
	expect(
		database.prepare('SELECT source_id, imported_at, source_created_at FROM photos_content_state').get(),
	).toStrictEqual({source_id: 'source', imported_at: 2, source_created_at: null})
	expect(
		database.prepare('SELECT source_id, resource_key, original_filename FROM photos_source_resources').get(),
	).toStrictEqual({source_id: 'source', resource_key: 'b'.repeat(64), original_filename: null})
	expect(
		database.prepare("SELECT version FROM schema_migrations WHERE module = 'photos' ORDER BY version").all(),
	).toStrictEqual([
		{version: 1},
		{version: 2},
		{version: 3},
		{version: 4},
		{version: 5},
		{version: 6},
		{version: 7},
		{version: 8},
		{version: 9},
		{version: 10},
		{version: 11},
		{version: 12},
		{version: 13},
		{version: 14},
		{version: 15},
		{version: 16},
	])
	database.close()
})

test('migrates an upstream v2 database by adding the durable backup resource identity relation', () => {
	const database = new BetterSqlite3(':memory:')
	migratePhotos(database)
	database.prepare("DELETE FROM schema_migrations WHERE module = 'photos' AND version >= 3").run()
	database.exec('DROP TABLE photos_source_resources')

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database
			.prepare('PRAGMA table_info(photos_source_resources)')
			.all()
			.map((column: any) => column.name),
	).toStrictEqual([
		'account_id',
		'source_id',
		'resource_key',
		'content_hash',
		'original_filename',
		'cloud_identifier',
		'resource_role',
	])
	database.close()
})

test('migrates the backup-source v2 lineage while preserving its durable resource relations', () => {
	const database = new BetterSqlite3(':memory:')
	const hash = Buffer.alloc(32, 0xef)
	migratePhotos(database)
	database.prepare("DELETE FROM schema_migrations WHERE module = 'photos' AND version >= 3").run()
	database.exec(`
		ALTER TABLE photos_content_state ADD COLUMN deleted_at INTEGER;
		CREATE TABLE photos_deletion_targets(
			account_id TEXT NOT NULL,
			content_hash BLOB NOT NULL,
			virtual_path TEXT NOT NULL,
			PRIMARY KEY(account_id, content_hash, virtual_path),
			FOREIGN KEY(account_id, content_hash)
				REFERENCES photos_content_state(account_id, content_hash) ON DELETE CASCADE
		) WITHOUT ROWID;
		INSERT INTO photos_sources(id, account_id, type, name, created_at)
			VALUES ('iphone:source', 'alice', 'iphone', 'Phone', 1);
	`)
	database
		.prepare(
			`INSERT INTO photos_content_state(account_id, content_hash, source_id, is_favorite, imported_at, deleted_at)
			VALUES ('alice', ?, 'iphone:source', 1, 2, 123)`,
		)
		.run(hash)
	database
		.prepare(
			`INSERT INTO photos_source_resources(account_id, source_id, resource_key, content_hash)
			VALUES ('alice', 'iphone:source', ?, ?)`,
		)
		.run('a'.repeat(64), hash)
	database.prepare("INSERT INTO photos_deletion_targets VALUES ('alice', ?, '/Home/photo.heic')").run(hash)

	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database
			.prepare('SELECT source_id, resource_key, lower(hex(content_hash)) AS content_hash FROM photos_source_resources')
			.all(),
	).toStrictEqual([{source_id: 'iphone:source', resource_key: 'a'.repeat(64), content_hash: hash.toString('hex')}])
	expect(database.prepare('SELECT source_id, is_favorite, imported_at FROM photos_content_state').all()).toStrictEqual([
		{source_id: 'iphone:source', is_favorite: 1, imported_at: 2},
	])
	expect(
		database.prepare("SELECT name FROM sqlite_schema WHERE name = 'photos_deletion_targets'").get(),
	).toBeUndefined()
	database.close()
})

test('keeps Photos migration versions independent from other umbrel.db modules', () => {
	const database = new BetterSqlite3(':memory:')
	database.exec(`
		CREATE TABLE schema_migrations(
			module TEXT NOT NULL,
			version INTEGER NOT NULL,
			applied_at INTEGER NOT NULL,
			PRIMARY KEY(module, version)
		);
		INSERT INTO schema_migrations VALUES ('future-module', 999, 1);
	`)
	expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
	expect(
		database.prepare('SELECT module, version FROM schema_migrations ORDER BY module, version').all(),
	).toStrictEqual([
		{module: 'future-module', version: 999},
		{module: PHOTOS_MIGRATION_MODULE, version: 1},
		{module: PHOTOS_MIGRATION_MODULE, version: 2},
		{module: PHOTOS_MIGRATION_MODULE, version: 3},
		{module: PHOTOS_MIGRATION_MODULE, version: 4},
		{module: PHOTOS_MIGRATION_MODULE, version: 5},
		{module: PHOTOS_MIGRATION_MODULE, version: 6},
		{module: PHOTOS_MIGRATION_MODULE, version: 7},
		{module: PHOTOS_MIGRATION_MODULE, version: 8},
		{module: PHOTOS_MIGRATION_MODULE, version: 9},
		{module: PHOTOS_MIGRATION_MODULE, version: 10},
		{module: PHOTOS_MIGRATION_MODULE, version: 11},
		{module: PHOTOS_MIGRATION_MODULE, version: 12},
		{module: PHOTOS_MIGRATION_MODULE, version: 13},
		{module: PHOTOS_MIGRATION_MODULE, version: 14},
		{module: PHOTOS_MIGRATION_MODULE, version: 15},
		{module: PHOTOS_MIGRATION_MODULE, version: 16},
	])
	database.close()
})

test('upgrades the v8 source trigger so renames are cheap while scope changes still invalidate', () => {
	const database = new BetterSqlite3(':memory:')
	try {
		migratePhotos(database)
		database.exec(`DELETE FROM schema_migrations WHERE module='photos' AND version>=9;
			DROP TRIGGER photos_read_model_photos_sources_update;
			CREATE TRIGGER photos_read_model_photos_sources_update AFTER UPDATE OF name ON photos_sources
			WHEN old.name IS NOT new.name BEGIN
				INSERT INTO photos_read_model_dirty_accounts VALUES(new.account_id) ON CONFLICT DO NOTHING;
			END;
			INSERT INTO photos_sources(id,account_id,type,name,scope_mode,scope_paths,created_at)
			VALUES('owner-source','owner','umbrel','Before','everything','[]',1);
			DELETE FROM photos_read_model_dirty_accounts;`)
		migratePhotos(database)
		database.exec("UPDATE photos_sources SET name='After' WHERE id='owner-source'")
		expect(database.prepare('SELECT * FROM photos_read_model_dirty_accounts').all()).toEqual([])
		database.exec(
			"UPDATE photos_sources SET scope_mode='only',scope_paths='[\"/Home/Camera\"]' WHERE id='owner-source'",
		)
		expect(database.prepare('SELECT * FROM photos_read_model_dirty_accounts').all()).toEqual([{account_id: 'owner'}])
		migratePhotos(database)
		expect(database.prepare('SELECT name FROM photos_sources').get()).toEqual({name: 'After'})
	} finally {
		database.close()
	}
})

test('adds a platform to phone sources without rebuilding them or their backups', () => {
	const database = new BetterSqlite3(':memory:')
	try {
		migratePhotos(database)
		// Back to v9: no platform column, and the source trigger v9 installed.
		database.exec(`DELETE FROM schema_migrations WHERE module='photos' AND version>=10;
			DROP TRIGGER photos_read_model_photos_sources_update;
			ALTER TABLE photos_sources DROP COLUMN platform;
			CREATE TRIGGER photos_read_model_photos_sources_update
			AFTER UPDATE OF account_id, type, scope_mode, scope_paths ON photos_sources
			WHEN old.account_id IS NOT new.account_id OR old.type IS NOT new.type
				OR old.scope_mode IS NOT new.scope_mode OR old.scope_paths IS NOT new.scope_paths BEGIN
				INSERT INTO photos_read_model_dirty_accounts VALUES(new.account_id) ON CONFLICT DO NOTHING;
			END;
			INSERT INTO photos_sources(id,account_id,type,name,created_at) VALUES('iphone:phone','alice','iphone','Pixel',1);`)
		const hash = Buffer.alloc(32, 1)
		database
			.prepare(
				"INSERT INTO photos_content_state(account_id, content_hash, source_id, imported_at) VALUES ('alice', ?, 'iphone:phone', 2)",
			)
			.run(hash)
		database
			.prepare(
				"INSERT INTO photos_source_resources(account_id, source_id, resource_key, content_hash) VALUES ('alice', 'iphone:phone', ?, ?)",
			)
			.run('a'.repeat(64), hash)
		database.exec('DELETE FROM photos_read_model_dirty_accounts; DELETE FROM photos_read_model_dirty_contents;')

		expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
		expect(database.prepare('SELECT id, type, name, platform FROM photos_sources').all()).toEqual([
			{id: 'iphone:phone', type: 'iphone', name: 'Pixel', platform: null},
		])
		expect(database.prepare('SELECT source_id FROM photos_content_state').all()).toEqual([{source_id: 'iphone:phone'}])
		expect(database.prepare('SELECT source_id FROM photos_source_resources').all()).toEqual([
			{source_id: 'iphone:phone'},
		])
		expect(database.prepare('SELECT * FROM photos_read_model_dirty_accounts').all()).toEqual([])

		// A rename stays cheap; learning the phone runs Android changes how its items show.
		database.exec("UPDATE photos_sources SET name='Pixel 8a' WHERE id='iphone:phone'")
		expect(database.prepare('SELECT * FROM photos_read_model_dirty_accounts').all()).toEqual([])
		database.exec("UPDATE photos_sources SET platform='android' WHERE id='iphone:phone'")
		expect(database.prepare('SELECT * FROM photos_read_model_dirty_accounts').all()).toEqual([{account_id: 'alice'}])
	} finally {
		database.close()
	}
})

test('upgrades v19 stored items without rebuilding their rows', async () => {
	const database = new BetterSqlite3(':memory:')
	try {
		await migrateFileIndex(
			database,
			fileIndexMigrations.filter(({version}) => version <= 19),
		)
		database.exec("INSERT INTO photos_library_items(account_id,id,source_name) VALUES('owner','kept','Before')")
		await migrateFileIndex(database)
		await migrateFileIndex(database)
		expect(database.prepare('SELECT account_id,id FROM photos_library_items').all()).toEqual([
			{account_id: 'owner', id: 'kept'},
		])
		expect(
			(database.pragma('table_info(photos_library_items)') as Array<{name: string}>).map(({name}) => name),
		).not.toContain('source_name')
	} finally {
		database.close()
	}
})

test('rejects a database created by a newer Photos version before changing it', () => {
	const database = new BetterSqlite3(':memory:')
	database.exec(`
		CREATE TABLE schema_migrations(
			module TEXT NOT NULL,
			version INTEGER NOT NULL,
			applied_at INTEGER NOT NULL,
			PRIMARY KEY(module, version)
		);
		INSERT INTO schema_migrations VALUES ('photos', 999, 1);
	`)
	expect(() => migratePhotos(database)).toThrow(UnsupportedPhotosSchemaError)
	expect(database.prepare("SELECT name FROM sqlite_schema WHERE name = 'items'").get()).toBeUndefined()
	database.close()
})

test('upgrades v10 backup receipts with no cloud identity', () => {
	const database = new BetterSqlite3(':memory:')
	try {
		migratePhotos(database)
		database.exec(`DELETE FROM schema_migrations WHERE module='photos' AND version>=11;
			DROP INDEX photos_source_resources_by_cloud_identifier;
			ALTER TABLE photos_source_resources DROP COLUMN resource_role;
			ALTER TABLE photos_source_resources DROP COLUMN cloud_identifier;
			INSERT INTO photos_sources(id,account_id,type,name,created_at) VALUES('phone','owner','iphone','iPhone',1);`)
		database
			.prepare(
				`INSERT INTO photos_source_resources(account_id,source_id,resource_key,content_hash,original_filename)
				VALUES('owner','phone',?,?,'IMG_0001.HEIC')`,
			)
			.run('a'.repeat(64), Buffer.alloc(32, 1))

		expect(migratePhotos(database)).toBe(PHOTOS_SCHEMA_VERSION)
		expect(
			database
				.prepare('SELECT resource_key, original_filename, cloud_identifier, resource_role FROM photos_source_resources')
				.all(),
		).toStrictEqual([
			{
				resource_key: 'a'.repeat(64),
				original_filename: 'IMG_0001.HEIC',
				cloud_identifier: null,
				resource_role: null,
			},
		])
		const plan = database
			.prepare(
				`EXPLAIN QUERY PLAN SELECT content_hash FROM photos_source_resources
					INDEXED BY photos_source_resources_by_cloud_identifier
				WHERE account_id = ? AND cloud_identifier = ? AND resource_role = ?`,
			)
			.all('owner', 'asset', 'photo') as Array<{detail: string}>
		expect(plan.map(({detail}) => detail)).toStrictEqual([
			'SEARCH photos_source_resources USING INDEX photos_source_resources_by_cloud_identifier (account_id=? AND cloud_identifier=? AND resource_role=?)',
		])
	} finally {
		database.close()
	}
})

test('journals a change to what is hidden for the read model, as it does a favorite', () => {
	const database = new BetterSqlite3(':memory:')
	migratePhotos(database)
	const hash = Buffer.alloc(32, 7)
	database
		.prepare(
			`INSERT INTO photos_sources(id, account_id, type, name, created_at) VALUES ('umbrel:owner', 'owner', 'umbrel', 'Umbrel', 1)`,
		)
		.run()
	database
		.prepare(
			`INSERT INTO photos_content_state(account_id, content_hash, source_id, is_favorite, imported_at)
			VALUES ('owner', ?, 'umbrel:owner', 0, 1)`,
		)
		.run(hash)
	expect(database.prepare('SELECT is_hidden FROM photos_content_state').get()).toStrictEqual({is_hidden: 0})
	database.exec('DELETE FROM photos_read_model_dirty_contents')
	database.prepare('UPDATE photos_content_state SET is_hidden = 1').run()
	expect(database.prepare('SELECT account_id, content_hash FROM photos_read_model_dirty_contents').all()).toStrictEqual(
		[{account_id: 'owner', content_hash: hash}],
	)
	expect(() => database.prepare('UPDATE photos_content_state SET is_hidden = 2').run()).toThrow()
	database.close()
})

test('upgrades v12 faces to keep how clear each is, copied from the faces where they can be read', async () => {
	const directory = await temporary.create()
	const embeddingsPath = nodePath.join(directory, 'embeddings.db')
	const embedding = new Float32Array(512)
	const store = new EmbeddingsStore(embeddingsPath)
	store.setFaces(Buffer.alloc(32, 1), [
		{box: {x: 0, y: 0, width: 0.5, height: 0.25}, score: 0.8, embedding},
		{box: {x: 0, y: 0, width: 0.1, height: 0.1}, score: 0.5, embedding},
	])
	store.setFaces(Buffer.alloc(32, 2), [{box: {x: 0, y: 0, width: 0.5, height: 0.5}, score: 0.9, atMs: 2000, embedding}])
	store.close()
	const database = new BetterSqlite3(nodePath.join(directory, 'umbrel.db'))
	try {
		migratePhotos(database)
		database.exec(`DELETE FROM schema_migrations WHERE module='photos' AND version>=13;
			DROP INDEX photos_faces_by_clarity;
			ALTER TABLE photos_faces DROP COLUMN clarity;
			ALTER TABLE photos_faces DROP COLUMN at_ms;
			INSERT INTO photos_people(id,account_id,created_at) VALUES('someone','owner',1),('another','member',1);`)
		const place = database.prepare('INSERT INTO photos_faces(account_id,content_hash,face,person_id) VALUES(?,?,?,?)')
		place.run('owner', Buffer.alloc(32, 1), 0, 'someone')
		place.run('owner', Buffer.alloc(32, 1), 1, null)
		place.run('owner', Buffer.alloc(32, 2), 0, 'someone')
		place.run('member', Buffer.alloc(32, 2), 0, 'another')
		// A content that has gone since, and its faces with it
		place.run('owner', Buffer.alloc(32, 3), 0, 'someone')

		expect(migratePhotos(database, embeddingsPath)).toBe(PHOTOS_SCHEMA_VERSION)
		expect(
			database
				.prepare(
					`SELECT account_id, content_hash, face, person_id, clarity, at_ms FROM photos_faces
					ORDER BY account_id DESC, content_hash, face`,
				)
				.all(),
		).toStrictEqual([
			{
				account_id: 'owner',
				content_hash: Buffer.alloc(32, 1),
				face: 0,
				person_id: 'someone',
				clarity: 0.8 * 0.5 * 0.25,
				at_ms: null,
			},
			{
				account_id: 'owner',
				content_hash: Buffer.alloc(32, 1),
				face: 1,
				person_id: null,
				clarity: 0.5 * 0.1 * 0.1,
				at_ms: null,
			},
			{
				account_id: 'owner',
				content_hash: Buffer.alloc(32, 2),
				face: 0,
				person_id: 'someone',
				clarity: 0.9 * 0.5 * 0.5,
				at_ms: 2000,
			},
			{
				account_id: 'owner',
				content_hash: Buffer.alloc(32, 3),
				face: 0,
				person_id: 'someone',
				clarity: null,
				at_ms: null,
			},
			{
				account_id: 'member',
				content_hash: Buffer.alloc(32, 2),
				face: 0,
				person_id: 'another',
				clarity: 0.9 * 0.5 * 0.5,
				at_ms: 2000,
			},
		])
		// What was read from is let go of, for whoever opens the database next
		expect(database.prepare("SELECT name FROM pragma_database_list WHERE name = 'embeddings'").all()).toEqual([])
		// Someone's faces from the clearest, without sorting them
		const plan = database
			.prepare(
				`EXPLAIN QUERY PLAN SELECT content_hash FROM photos_faces
				WHERE person_id = ? AND clarity IS NOT NULL ORDER BY clarity DESC LIMIT 1`,
			)
			.all('someone') as Array<{detail: string}>
		expect(plan.map(({detail}) => detail)).toStrictEqual([
			'SEARCH photos_faces USING COVERING INDEX photos_faces_by_clarity (person_id=? AND clarity>?)',
		])
	} finally {
		database.close()
	}
})

test('upgrades v12 faces where what the models found is missing, is no database or ends short, leaving them for later', async () => {
	const directory = await temporary.create()
	const notADatabase = nodePath.join(directory, 'embeddings.db')
	await fse.writeFile(notADatabase, 'not a database, whatever it was')
	// One that ends half-way through its faces
	const cutShort = nodePath.join(directory, 'short.db')
	const store = new EmbeddingsStore(cutShort)
	for (let content = 1; content <= 200; content++) {
		store.setFaces(Buffer.alloc(32, content), [
			{box: {x: 0, y: 0, width: 0.5, height: 0.5}, score: 0.9, embedding: new Float32Array(512)},
		])
	}
	store.close()
	await fse.truncate(cutShort, Math.floor((await fse.stat(cutShort)).size / 2))
	for (const embeddingsPath of [undefined, nodePath.join(directory, 'missing.db'), notADatabase, cutShort]) {
		const database = new BetterSqlite3(':memory:')
		try {
			migratePhotos(database)
			database.exec(`DELETE FROM schema_migrations WHERE module='photos' AND version>=13;
				DROP INDEX photos_faces_by_clarity;
				ALTER TABLE photos_faces DROP COLUMN clarity;
				ALTER TABLE photos_faces DROP COLUMN at_ms;
				INSERT INTO photos_people(id,account_id,created_at) VALUES('someone','owner',1);`)
			database
				.prepare("INSERT INTO photos_faces(account_id,content_hash,face,person_id) VALUES('owner',?,0,'someone')")
				.run(Buffer.alloc(32, 1))

			expect(migratePhotos(database, embeddingsPath)).toBe(PHOTOS_SCHEMA_VERSION)
			expect(database.prepare('SELECT face, person_id, clarity, at_ms FROM photos_faces').all()).toStrictEqual([
				{face: 0, person_id: 'someone', clarity: null, at_ms: null},
			])
			// Photos opens all the same, on the whole of the new schema
			expect(database.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'photos_faces_by_clarity'").get()).toBeTruthy()
			expect(database.prepare("SELECT name FROM pragma_database_list WHERE name = 'embeddings'").all()).toEqual([])
			expect(migratePhotos(database, embeddingsPath)).toBe(PHOTOS_SCHEMA_VERSION)
		} finally {
			database.close()
		}
	}
})
