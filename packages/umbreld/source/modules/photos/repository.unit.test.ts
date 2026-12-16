import nodePath from 'node:path'

import BetterSqlite3 from 'better-sqlite3'
import {expect, test} from 'vitest'

import EmbeddingsStore from '../files/embeddings-store.ts'
import {migrateFileIndex} from '../files/file-index/migrations.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import {migratePhotos} from './migrations.ts'
import PhotosRepository from './repository.ts'
import type {PhotoFilter} from './types.ts'

test('single-photo reads use stored items without projecting the library as it grows', async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		database.exec(`
			INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1);
		`)
		const content = database.prepare('INSERT INTO contents(id, blake3, size, created_at) VALUES (?, ?, 100, 1)')
		const entry = database.prepare(`
			INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms, hidden, thumbnail_identity_kind, content_id)
			VALUES (1, ?, ?, 'file', 100, 1, 0, 'content', ?)
		`)
		const metadata = database.prepare(`
			INSERT INTO media_metadata(content_id, state, kind, taken_at, width, height, duration_ms, live_identifier, updated_at)
			VALUES (?, 'ready', ?, 1000, 100, 50, ?, ?, 1)
		`)
		const hash = (id: number) => {
			const value = Buffer.alloc(32)
			value.writeUInt32BE(id)
			return value
		}
		const insert = database.transaction((from: number, to: number) => {
			for (let id = from; id <= to; id++) {
				const video = id === 2
				const name = `${id}.${video ? 'mov' : 'jpg'}`
				content.run(id, hash(id))
				entry.run(name, name, id)
				metadata.run(id, video ? 'video' : 'photo', video ? 3000 : null, id <= 2 ? 'live-pair' : null)
			}
		})
		insert(1, 2)
		const repository = new PhotosRepository()
		const stillId = hash(1).toString('hex')
		const motionId = hash(2).toString('hex')

		// Drain indexing changes before measuring reads. The stored read model
		// must avoid reconstructing items after either initial or incremental sync.
		const projected = new Set<string>()
		database.function('hex', {deterministic: true}, (value: Buffer) => {
			projected.add(value.toString('hex'))
			return value.toString('hex').toUpperCase()
		})
		const assertReads = () => {
			projected.clear()
			expect(repository.getItem(database, 'owner', stillId)).toMatchObject({
				id: stillId,
				subKind: 'live',
				path: '/Home/1.jpg',
			})
			expect([...projected].every((id) => id === stillId || id === motionId)).toBe(true)
			projected.clear()
			expect(repository.resolveLiveCompanion(database, 'owner', stillId)).toEqual({
				id: motionId,
				path: '/Home/2.mov',
			})
			expect([...projected].every((id) => id === stillId || id === motionId)).toBe(true)
			expect(repository.getItem(database, 'owner', motionId)).toBeUndefined()
			expect(repository.getItem(database, 'member', stillId)).toBeUndefined()
			expect(repository.resolveLiveCompanion(database, 'member', stillId)).toBeUndefined()
		}
		repository.syncAll(database)
		assertReads()
		insert(3, 10_000)
		repository.syncAll(database)
		assertReads()
		repository.upsertBackupSource(database, 'owner', 'small-phone', 'Small phone', 1)
		for (const value of [3, 7]) {
			database
				.prepare(
					`INSERT INTO umbrel.photos_source_resources(account_id, source_id, resource_key, content_hash)
				VALUES ('owner', 'small-phone', ?, ?)`,
				)
				.run(hash(value).toString('hex'), hash(value))
		}
		const sourcePage = repository.listItems(database, 'owner', {sourceIds: ['small-phone']}, undefined, 1)
		const sourceNext = repository.listItems(database, 'owner', {sourceIds: ['small-phone']}, sourcePage.nextCursor, 1)
		expect(sourcePage.total).toBe(2)
		expect(sourceNext.total).toBeUndefined()
		expect([...sourcePage.items, ...sourceNext.items].map(({id}) => id)).toEqual(
			[3, 7].map((value) => hash(value).toString('hex')),
		)
		expect(sourceNext.nextCursor).toBeUndefined()
		expect(repository.listItems(database, 'member', {sourceIds: ['small-phone']}, undefined, 10)).toEqual({
			items: [],
			total: 0,
		})
		const builtinSource = repository.listSources(database, 'owner').find(({type}) => type === 'umbrel')!
		const largeSource = repository.listItems(database, 'owner', {sourceIds: [builtinSource.id]}, undefined, 2)
		expect(largeSource.total).toBe(9997)
		expect(
			repository.listItems(database, 'owner', {sourceIds: [builtinSource.id]}, largeSource.nextCursor, 2).items,
		).toHaveLength(2)
		repository.syncAll(database)
		projected.clear()
		expect(repository.listItems(database, 'owner', {favorite: true}, undefined, 2)).toEqual({items: [], total: 0})
		expect(projected.size).toBe(0)
		repository.setFavorite(database, 'owner', [stillId], true)
		const favorite = repository.listItems(database, 'owner', {favorite: true}, undefined, 2)
		expect(favorite).toMatchObject({total: 1, items: [{id: stillId, subKind: 'live'}]})
		expect([...projected].every((value) => value === stillId || value === motionId)).toBe(true)
		// A large candidate set must retain every match when it falls back to
		// the broad projection, including the count and subsequent pages.
		database
			.prepare('UPDATE umbrel.photos_content_state SET is_favorite = (content_hash >= ? AND content_hash <= ?)')
			.run(hash(3), hash(1003))
		repository.syncAll(database)
		const first = repository.listItems(database, 'owner', {favorite: true}, undefined, 2)
		const second = repository.listItems(database, 'owner', {favorite: true}, first.nextCursor, 2)
		expect(first.total).toBe(1001)
		expect(second.total).toBeUndefined()
		expect([...first.items, ...second.items].map(({id}) => id)).toEqual(
			[3, 4, 5, 6].map((value) => hash(value).toString('hex')),
		)
	} finally {
		database.close()
		durable.close()
		await temporary.destroyRoot()
	}
})

test('optimized Photos reads preserve counts, source membership, filters and neighboring-item order', async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	const hash = (value: number) => {
		const buffer = Buffer.alloc(32)
		buffer.writeUInt32BE(value)
		return buffer
	}
	const id = (value: number) => hash(value).toString('hex')
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		database.exec(`INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1),
				(2, '/Trash', '/trash', 'owner', 'trash', 1, 1, 1),
				(3, '/Users/member/Home', '/member', 'member', 'home', 1, 1, 1)`)
		const entry = database.prepare(`INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms,
			hidden, thumbnail_identity_kind, content_id) VALUES (?, ?, ?, 'file', 100, 1, 0, 'content', ?)`)
		for (let value = 1; value <= 8; value++) {
			const video = value === 2 || value === 4
			const name = `${value}.${video ? 'mov' : value === 5 ? 'png' : 'jpg'}`
			database
				.prepare('INSERT INTO contents(id, blake3, size, created_at) VALUES (?, ?, 100, 1)')
				.run(value, hash(value))
			entry.run(value === 7 ? 2 : value === 8 ? 3 : 1, name, name, value)
			database
				.prepare(
					`INSERT INTO media_metadata(content_id, state, kind, sub_kind, taken_at, width, height,
				duration_ms, live_identifier, updated_at) VALUES (?, 'ready', ?, ?, ?, 100, 50, ?, ?, 1)`,
				)
				.run(
					value,
					video ? 'video' : 'photo',
					value === 6 ? 'panorama' : null,
					value <= 3 ? 1000 : (value - 2) * 1000,
					video ? 3000 : null,
					value <= 2 ? 'live-pair' : null,
				)
		}
		entry.run(1, 'coastal-copy.jpg', 'coastal-copy.jpg', 3)
		database.exec('UPDATE entries SET search_name = name, search_name_folded = lower(name)')
		const repository = new PhotosRepository()
		repository.upsertBackupSource(database, 'owner', 'phone-a', 'Phone A', 1)
		repository.upsertBackupSource(database, 'owner', 'phone-b', 'Phone B', 2)
		const resource =
			database.prepare(`INSERT INTO umbrel.photos_source_resources(account_id, source_id, resource_key, content_hash)
			VALUES ('owner', ?, ?, ?)`)
		resource.run('phone-a', id(11), hash(3))
		resource.run('phone-a', id(12), hash(3))
		resource.run('phone-b', id(13), hash(3))
		repository.syncAll(database)
		repository.setFavorite(database, 'owner', [id(3), id(6)], true)
		const album = repository.createAlbum(database, 'owner', 'Selected', [id(3), id(6)])
		const memberAlbum = repository.createAlbum(database, 'member', 'Private', [id(8)])
		const builtin = repository.listSources(database, 'owner').find(({type}) => type === 'umbrel')!
		expect(repository.listItems(database, 'owner', {sourceIds: ['phone-a', 'phone-b']}, undefined, 10)).toMatchObject({
			total: 1,
			items: [{id: id(3)}],
		})
		expect(repository.listItems(database, 'owner', {sourceIds: ['phone-a'], kind: 'video'}, undefined, 10)).toEqual({
			items: [],
			total: 0,
		})
		expect(
			repository.listItems(database, 'owner', {sourceIds: [builtin.id], deleted: true}, undefined, 10),
		).toMatchObject({
			total: 1,
			items: [{id: id(7)}],
		})
		expect(repository.summary(database, 'owner')).toEqual({
			counts: {items: 5, favorites: 2, photos: 4, videos: 1, deleted: 1, shared: 0},
			sizeBytes: 500,
			bySubKind: {live: 1, panorama: 1, screenshot: 1, spherical: 0},
			bySource: {[builtin.id]: 4, 'phone-a': 1, 'phone-b': 1},
			months: [{year: 1970, month: 1, count: 5}],
		})
		expect(repository.listSources(database, 'owner')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({id: builtin.id, stats: {photos: 3, videos: 1, sizeBytes: 400}}),
				expect.objectContaining({id: 'phone-a', stats: {photos: 1, videos: 0, sizeBytes: 100}}),
				expect.objectContaining({id: 'phone-b', stats: {photos: 1, videos: 0, sizeBytes: 100}}),
			]),
		)
		const first = repository.listItems(database, 'owner', {kind: 'photo'}, undefined, 2)
		const second = repository.listItems(database, 'owner', {kind: 'photo'}, first.nextCursor, 2)
		expect(first.total).toBe(4)
		expect(second.total).toBeUndefined()
		expect([...first.items, ...second.items].map(({id}) => id)).toEqual([id(6), id(5), id(1), id(3)])
		for (const filter of [{favorite: true}, {albumIds: [album.id]}]) {
			expect(repository.listItems(database, 'owner', filter, undefined, 10).items.map(({id}) => id)).toEqual([
				id(6),
				id(3),
			])
		}
		expect(
			repository.listItems(
				database,
				'owner',
				{favorite: true, albumIds: [album.id], kind: 'photo', dates: [{from: 1000, to: 2000}]},
				undefined,
				10,
			),
		).toMatchObject({total: 1, items: [{id: id(3)}]})
		expect(repository.listItems(database, 'owner', {query: 'coastal'}, undefined, 10)).toMatchObject({
			total: 1,
			items: [{id: id(3)}],
		})
		expect(repository.listItems(database, 'owner', {query: '8.jpg'}, undefined, 10)).toEqual({items: [], total: 0})
		expect(() => repository.listItems(database, 'owner', {albumIds: ['missing']}, 'invalid', 10)).toThrow()
		expect(repository.listItems(database, 'owner', {albumIds: [memberAlbum.id]}, undefined, 10)).toEqual({
			total: 0,
			items: [],
		})
		expect(repository.listItems(database, 'owner', {subKind: 'spherical'}, undefined, 10)).toEqual({
			total: 0,
			items: [],
		})
		expect(repository.listItems(database, 'owner', {deleted: true}, undefined, 10)).toMatchObject({
			total: 1,
			items: [{id: id(7)}],
		})
		expect(repository.neighbors(database, 'owner', id(5), {})).toEqual({prevId: id(6), nextId: id(4)})
		expect(repository.neighbors(database, 'owner', id(5), {kind: 'photo'})).toEqual({prevId: id(6), nextId: id(1)})
		expect(repository.neighbors(database, 'owner', id(1), {kind: 'photo'})).toEqual({prevId: id(5), nextId: id(3)})
		expect(repository.neighbors(database, 'owner', id(6), {favorite: true})).toEqual({nextId: id(3)})
		expect(repository.neighbors(database, 'owner', id(3), {favorite: true})).toEqual({prevId: id(6)})
		expect(repository.neighbors(database, 'owner', id(6), {})).toEqual({nextId: id(5)})
		expect(repository.neighbors(database, 'owner', id(3), {})).toEqual({prevId: id(1)})
		expect(repository.neighbors(database, 'owner', id(4), {kind: 'photo'})).toBeUndefined()
		expect(repository.neighbors(database, 'member', id(1), {})).toBeUndefined()
	} finally {
		database.close()
		durable.close()
		await temporary.destroyRoot()
	}
})

test('a search of Photos finds a photo by its name where nothing the models made is there to look in', async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		// As on a device the models do not run on: no database of what they made is attached
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		database.exec(`
			INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1);
			INSERT INTO contents(id, blake3, size, created_at) VALUES (1, x'${'01'.repeat(32)}', 100, 1), (2, x'${'02'.repeat(32)}', 100, 1);
			INSERT INTO entries(root_id, relative_path, name, search_name, search_name_folded, type, size, modified_ms,
				hidden, thumbnail_identity_kind, content_id)
			VALUES (1, 'beach.jpg', 'beach.jpg', 'beach.jpg', 'beach.jpg', 'file', 100, 1, 0, 'content', 1),
				(1, 'forest.jpg', 'forest.jpg', 'forest.jpg', 'forest.jpg', 'file', 100, 1, 0, 'content', 2);
			INSERT INTO media_metadata(content_id, state, kind, taken_at, width, height, updated_at)
			VALUES (1, 'ready', 'photo', 1000, 100, 50, 1), (2, 'ready', 'photo', 2000, 100, 50, 1);
		`)
		const repository = new PhotosRepository()

		const found = repository.search(database, 'owner', {type: 'query', text: 'beach', scope: 'photos', limit: 10})
		expect(found.map(({path}) => path)).toEqual(['/Home/beach.jpg'])
		expect(repository.search(database, 'owner', {type: 'insights', path: '/Home/beach.jpg'})).toEqual({})

		// Only by the words long enough to be looked up: a shorter one finds
		// nothing by itself, and next to a longer one is not looked for
		const paths = (text: string) =>
			repository.search(database, 'owner', {type: 'query', text, scope: 'photos', limit: 10}).map(({path}) => path)
		expect(paths('be')).toEqual([])
		expect(paths('at beach')).toEqual(['/Home/beach.jpg'])
		// With nothing typed, everything in the view as Photos lists it
		expect(paths('')).toEqual(['/Home/forest.jpg', '/Home/beach.jpg'])

		// What was found is read by its hash, however large the library around
		// it is, and not by walking the timeline
		const reads: Array<{sql: string; parameters: unknown[]}> = []
		const prepare = database.prepare.bind(database)
		database.prepare = ((sql: string) => {
			const statement = prepare(sql)
			if (!/FROM logical_items\s+WHERE content_hash IN \(SELECT unhex/.test(sql)) return statement
			const all = statement.all.bind(statement)
			statement.all = (...parameters: unknown[]) => {
				reads.push({sql, parameters})
				return all(...parameters)
			}
			return statement
		}) as typeof database.prepare
		for (const scope of ['photos', 'everything'] as const) {
			repository.search(database, 'owner', {type: 'query', text: 'beach', scope, limit: 10})
		}
		database.prepare = prepare
		expect(reads).toHaveLength(2)
		for (const {sql, parameters} of reads) {
			const plan = database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all(...parameters) as Array<{detail: string}>
			expect(plan[0]!.detail).toMatch(
				/^SEARCH item USING INDEX photos_library_items_key \(account_id=\? AND content_hash=\?/,
			)
		}
	} finally {
		durable.close()
		database.close()
		await temporary.destroyRoot()
	}
})

test('counts how far along the work is on the files of the account asking', async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		// The owner has three files and a member two, one of them a copy of one of the owner's
		database.exec(`
			INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1), (2, '/Users/member', '/member', 'member', 'home', 1, 1, 1);
			INSERT INTO contents(id, blake3, size, created_at)
			VALUES (1, x'${'01'.repeat(32)}', 1, 1), (2, x'${'02'.repeat(32)}', 1, 1), (3, x'${'03'.repeat(32)}', 1, 1), (4, x'${'04'.repeat(32)}', 1, 1);
			INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms, hidden, thumbnail_identity_kind, content_id)
			VALUES (1, 'a.jpg', 'a.jpg', 'file', 1, 1, 0, 'content', 1), (1, 'b.jpg', 'b.jpg', 'file', 1, 1, 0, 'content', 2),
				(1, 'c.jpg', 'c.jpg', 'file', 1, 1, 0, 'content', 3), (2, 'c.jpg', 'c.jpg', 'file', 1, 1, 0, 'content', 3),
				(2, 'd.txt', 'd.txt', 'file', 1, 1, 0, 'content', 4);
			INSERT INTO model_work(content_id, model, state)
			VALUES (1, 'embedding', 'ready'), (2, 'embedding', 'pending'), (3, 'embedding', 'ready'), (4, 'text', 'pending');
			INSERT INTO thumbnail_variants(content_id, variant, state, updated_at)
			VALUES (1, 'preview-192-webp-v1', 'ready', 1), (3, 'preview-192-webp-v1', 'pending', 1);
		`)
		const repository = new PhotosRepository()
		const status = (accountId: string) => repository.search(database, accountId, {type: 'status'})
		const progress = (accountId: string) => repository.search(database, accountId, {type: 'progress'})

		expect(status('owner')).toEqual({total: 3, completed: 2})
		expect(status('member')).toEqual({total: 2, completed: 1})
		expect(progress('owner')).toMatchObject({
			embedding: {completed: 2, total: 3},
			text: {total: 0},
			previews: {completed: 1, total: 2},
		})
		expect(progress('member')).toMatchObject({
			embedding: {completed: 1, total: 1},
			text: {completed: 0, total: 1},
			previews: {completed: 0, total: 1},
		})

		// With no other account on the device, all the work there is is the owner's
		database.exec(`DELETE FROM entries WHERE root_id = 2; DELETE FROM index_roots WHERE id = 2`)
		expect(status('owner')).toEqual({total: 4, completed: 2})
		expect(progress('owner')).toMatchObject({embedding: {completed: 2, total: 3}, text: {completed: 0, total: 1}})
	} finally {
		durable.close()
		database.close()
		await temporary.destroyRoot()
	}
})

test('hidden items leave every read of the library and stay where they are in Trash', async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	const hash = (value: number) => {
		const buffer = Buffer.alloc(32)
		buffer.writeUInt32BE(value)
		return buffer
	}
	const id = (value: number) => hash(value).toString('hex')
	const ids = (page: {items: Array<{id: string}>}) => page.items.map((item) => item.id)
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		database.exec(`INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1),
				(2, '/Trash', '/trash', 'owner', 'trash', 1, 1, 1),
				(3, '/Users/member/Home', '/member', 'member', 'home', 1, 1, 1)`)
		const entry = database.prepare(`INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms,
			hidden, thumbnail_identity_kind, content_id) VALUES (?, ?, ?, 'file', 100, 1, 0, 'content', ?)`)
		// 1–4 in Home, 5 in Trash, 6 in both, 7 and 8 a Live Photo in Home
		const roots: Record<number, number[]> = {5: [2], 6: [1, 2]}
		for (let value = 1; value <= 8; value++) {
			const video = value === 3 || value === 8
			const name = `${value}.${video ? 'mov' : 'jpg'}`
			database
				.prepare('INSERT INTO contents(id, blake3, size, created_at) VALUES (?, ?, 100, 1)')
				.run(value, hash(value))
			for (const root of roots[value] ?? [1]) entry.run(root, name, name, value)
			database
				.prepare(
					`INSERT INTO media_metadata(content_id, state, kind, taken_at, width, height,
				duration_ms, live_identifier, updated_at) VALUES (?, 'ready', ?, ?, 100, 50, ?, ?, 1)`,
				)
				.run(value, video ? 'video' : 'photo', value * 1000, video ? 3000 : null, value >= 7 ? 'live-pair' : null)
		}
		database.exec('UPDATE entries SET search_name = name, search_name_folded = lower(name)')
		const repository = new PhotosRepository()
		// A phone backed up 1 and 4
		repository.upsertBackupSource(database, 'owner', 'phone', 'Phone', 1)
		const resource =
			database.prepare(`INSERT INTO umbrel.photos_source_resources(account_id, source_id, resource_key, content_hash)
			VALUES ('owner', 'phone', ?, ?)`)
		resource.run(id(101), hash(1))
		resource.run(id(104), hash(4))
		repository.syncAll(database)
		repository.setFavorite(database, 'owner', [id(4)], true)
		const album = repository.createAlbum(database, 'owner', 'Trip', [id(2), id(4)])
		repository.setAlbumCover(database, 'owner', album.id, id(4))
		expect(repository.hasHidden(database, 'owner')).toBe(false)

		// Hiding is by the account, of what is in its library
		expect(repository.setHidden(database, 'member', [id(4)], true)).toBe(0)
		expect(repository.setHidden(database, 'owner', [id(4), id(6), id(7)], true)).toBe(3)
		expect(repository.setHidden(database, 'owner', [id(4)], true)).toBe(0)
		expect(repository.hasHidden(database, 'owner')).toBe(true)
		expect(repository.hasHidden(database, 'member')).toBe(false)

		// The library, as read now and as rebuilt from what is kept in umbrel.db
		for (const rebuild of [false, true]) {
			if (rebuild) repository.syncAll(database)
			expect(ids(repository.listItems(database, 'owner', {}, undefined, 10))).toEqual([id(3), id(2), id(1)])
			expect(repository.listItems(database, 'owner', {hidden: true}, undefined, 10)).toMatchObject({
				total: 3,
				items: [{id: id(7)}, {id: id(6)}, {id: id(4)}],
			})
			expect(repository.listItems(database, 'owner', {hidden: true, kind: 'photo'}, undefined, 10).total).toBe(3)
			expect(repository.listItems(database, 'owner', {favorite: true}, undefined, 10)).toEqual({items: [], total: 0})
			expect(ids(repository.listItems(database, 'owner', {albumIds: [album.id]}, undefined, 10))).toEqual([id(2)])
			expect(ids(repository.listItems(database, 'owner', {query: '4.jpg'}, undefined, 10))).toEqual([])
			// Deleted lists what is in Trash whether it was hidden or not
			expect(ids(repository.listItems(database, 'owner', {deleted: true}, undefined, 10))).toEqual([id(6), id(5)])
			expect(repository.listItems(database, 'owner', {deleted: true, hidden: true}, undefined, 10).total).toBe(0)
		}
		expect(repository.summary(database, 'owner')).toMatchObject({
			counts: {items: 3, favorites: 0, photos: 2, videos: 1, deleted: 2},
			sizeBytes: 300,
			bySubKind: {live: 0},
			months: [{year: 1970, month: 1, count: 3}],
		})
		expect(repository.listAlbums(database, 'owner')).toMatchObject([
			{id: album.id, count: 1, coverId: id(2), takenFrom: 2000, takenTo: 2000},
		])
		expect(repository.listSources(database, 'owner')).toEqual(
			expect.arrayContaining([
				expect.objectContaining({type: 'umbrel', stats: {photos: 1, videos: 1, sizeBytes: 200}}),
				expect.objectContaining({id: 'phone', stats: {photos: 1, videos: 0, sizeBytes: 100}}),
			]),
		)
		// … but removing the phone with its items takes the hidden one too, and says so
		expect(repository.sourceRemovalItemCount(database, 'owner', 'phone')).toEqual({items: 2, trashed: 2})

		// Walked within what the view lists: the library steps over Hidden, and
		// Hidden steps through itself alone
		expect(repository.neighbors(database, 'owner', id(3), {})).toEqual({nextId: id(2)})
		expect(repository.neighbors(database, 'owner', id(4), {})).toBeUndefined()
		expect(repository.neighbors(database, 'owner', id(6), {hidden: true})).toEqual({prevId: id(7), nextId: id(4)})
		expect(repository.neighbors(database, 'owner', id(6), {hidden: true, query: '6.jpg'})).toEqual({})

		// Searched like the view it is: the library's search never finds what is
		// hidden, and Hidden's finds only that, by its name, by what it shows and
		// by the places it was taken in
		database.exec(`UPDATE media_metadata SET place_city = 2988507, place_country = 'FR' WHERE content_id = 4;
			UPDATE media_metadata SET place_city = 3169070, place_country = 'IT' WHERE content_id = 1`)
		expect(repository.search(database, 'owner', {type: 'places'})).toEqual([{city: 3169070, country: 'IT'}])
		expect(repository.search(database, 'owner', {type: 'places', hidden: true})).toEqual([
			{city: 2988507, country: 'FR'},
		])
		const embeddingsPath = nodePath.join(directory, 'embeddings.db')
		const store = new EmbeddingsStore(embeddingsPath)
		// What each shows, as like what is typed as `similarity` says
		const shows = (similarity: number) =>
			Int8Array.from({length: 768}, (_, index) =>
				Math.round(127 * (index === 0 ? similarity : index === 1 ? Math.sqrt(1 - similarity ** 2) : 0)),
			)
		for (const [value, similarity] of [
			[1, 0.8],
			[2, 0.75],
			[4, 0.72],
			[6, 0.78],
		] as const) {
			store.set(hash(value), shows(similarity))
		}
		store.close()
		database.prepare('ATTACH DATABASE ? AS embeddings').run(embeddingsPath)
		const typed = Float32Array.from({length: 768}, (_, index) => (index === 0 ? 1 : 0))
		const search = (text: string, filter: PhotoFilter = {}, embedding?: Float32Array) =>
			repository
				.search(database, 'owner', {type: 'query', text, embedding, scope: 'photos', limit: 10, filter})
				.map(({path}) => path)
		expect(search('4.jpg')).toEqual([])
		expect(search('4.jpg', {hidden: true})).toEqual(['/Home/4.jpg'])
		expect(search('beach', {}, typed)).toEqual(['/Home/1.jpg', '/Home/2.jpg'])
		expect(search('beach', {hidden: true}, typed)).toEqual(['/Home/6.jpg', '/Home/4.jpg'])
		database.exec('DETACH DATABASE embeddings')

		// By id: only with Hidden open, except a copy in Trash, which Deleted shows
		expect(repository.getItem(database, 'owner', id(4))).toBeUndefined()
		expect(repository.getItem(database, 'owner', id(4), false, true)).toMatchObject({id: id(4), isFavorite: true})
		expect(repository.getItem(database, 'owner', id(6), true)).toMatchObject({path: '/Trash/6.jpg'})
		expect(repository.resolveItems(database, 'owner', [id(1), id(4)])).toMatchObject([{id: id(1)}])
		expect(repository.resolveItems(database, 'owner', [id(1), id(4)], true)).toMatchObject([{id: id(1)}, {id: id(4)}])
		expect(repository.resolveItems(database, 'owner', [id(6)])).toMatchObject([{path: '/Trash/6.jpg'}])
		expect(repository.resolveItems(database, 'owner', [id(6)], true)).toMatchObject([{path: '/Home/6.jpg'}])
		expect(repository.resolveLiveCompanion(database, 'owner', id(7))).toBeUndefined()
		expect(repository.resolveLiveCompanion(database, 'owner', id(7), true)).toEqual({id: id(8), path: '/Home/8.mov'})

		// Brought back, it is where it was, a favorite in its album again
		expect(repository.setHidden(database, 'owner', [id(4)], false)).toBe(1)
		expect(ids(repository.listItems(database, 'owner', {favorite: true}, undefined, 10))).toEqual([id(4)])
		expect(repository.listAlbums(database, 'owner')).toMatchObject([{count: 2, coverId: id(4)}])
		expect(repository.listItems(database, 'owner', {hidden: true}, undefined, 10).total).toBe(2)
		expect(repository.setHidden(database, 'owner', [id(6), id(7)], false)).toBe(2)
		expect(repository.hasHidden(database, 'owner')).toBe(false)
	} finally {
		database.close()
		durable.close()
		await temporary.destroyRoot()
	}
})

test("hides someone's photos, the ones still to come too, and brings back what nobody else keeps hidden", async () => {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	const hash = (value: number) => {
		const buffer = Buffer.alloc(32)
		buffer.writeUInt32BE(value)
		return buffer
	}
	const id = (value: number) => hash(value).toString('hex')
	const [ANNA, BEN, CARL] = [0, 1, 2] as const
	try {
		migratePhotos(durable)
		await migrateFileIndex(database)
		database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
		database.exec(`INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
			VALUES (1, '/Home', '/home', 'owner', 'home', 1, 1, 1),
				(2, '/Trash', '/trash', 'owner', 'trash', 1, 1, 1),
				(3, '/Users/member/Home', '/member', 'member', 'home', 1, 1, 1)`)
		const add = (value: number, root = 1) => {
			database
				.prepare('INSERT INTO contents(id, blake3, size, created_at) VALUES (?, ?, 100, 1)')
				.run(value, hash(value))
			database
				.prepare(
					`INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms,
					hidden, thumbnail_identity_kind, content_id) VALUES (?, ?, ?, 'file', 100, 1, 0, 'content', ?)`,
				)
				.run(root, `${value}.jpg`, `${value}.jpg`, value)
			database
				.prepare(
					`INSERT INTO media_metadata(content_id, state, kind, taken_at, width, height, updated_at)
					VALUES (?, 'ready', 'photo', ?, 100, 50, 1)`,
				)
				.run(value, value * 1000)
		}
		const embeddingsPath = nodePath.join(directory, 'embeddings.db')
		const store = new EmbeddingsStore(embeddingsPath)
		const meet = (value: number, who: readonly number[]) =>
			store.setFaces(
				hash(value),
				who.map((person, index) => ({
					box: {x: 0.1 + index * 0.4, y: 0.1, width: 0.3, height: 0.3},
					score: 0.9,
					embedding: Float32Array.from({length: 512}, (_, at) => (at === person ? 1 : 0)),
				})),
			)
		// Anna in 1–3 and in Trash 7, Ben in 3–5 (3 with Anna), Carl in 8–10, nobody in 6
		const faces: Record<number, number[]> = {
			1: [ANNA],
			2: [ANNA],
			3: [ANNA, BEN],
			4: [BEN],
			5: [BEN],
			7: [ANNA],
			8: [CARL],
			9: [CARL],
			10: [CARL],
		}
		for (let value = 1; value <= 10; value++) {
			add(value, value === 7 ? 2 : 1)
			if (faces[value]) meet(value, faces[value])
		}
		database.prepare('ATTACH DATABASE ? AS embeddings').run(embeddingsPath)
		const repository = new PhotosRepository()
		repository.syncAll(database)
		const place = (...values: number[]) => repository.assignFaces(database, values.map(hash))
		// Trash gives nobody faces, so 7 is placed while it is still in Home
		database.exec('UPDATE entries SET root_id = 1 WHERE content_id = 7')
		repository.syncAll(database)
		expect(place(1, 2, 3, 4, 5, 7, 8, 9, 10)).toEqual({people: ['owner'], library: []})
		database.exec('UPDATE entries SET root_id = 2 WHERE content_id = 7')
		repository.syncAll(database)
		const people = repository.listPeople(database, 'owner', false)
		const of = (value: number) =>
			people.find(({id: personId}) =>
				repository.getItem(database, 'owner', id(value))!.people.some((person) => person.id === personId),
			)!.id
		const [anna, ben, carl] = [of(1), of(4), of(8)]
		repository.changePeople(database, 'owner', {type: 'rename', id: anna, name: 'Anna'})
		repository.changePeople(database, 'owner', {type: 'rename', id: ben, name: 'Ben'})
		const listed = (filter: PhotoFilter) =>
			repository
				.listItems(database, 'owner', filter, undefined, 20)
				.items.map((item) => Number.parseInt(item.id.slice(0, 8), 16))
				.sort((a, b) => a - b)
		const counts = (list: Array<{id: string; count: number}>) =>
			Object.fromEntries(
				list.map(({id, count}) => [id === anna ? 'Anna' : id === ben ? 'Ben' : id === carl ? 'Carl' : id, count]),
			)
		const shown = () => counts(repository.listPeople(database, 'owner', false))
		const hidden = () => counts(repository.listHiddenPeople(database, 'owner'))
		const named = (inHidden: boolean) =>
			repository
				.search(database, 'owner', {type: 'people', hidden: inHidden})
				.map(({name}) => name)
				.sort()
		const set = (ids: string[], hide: boolean) => repository.setPeoplePhotosHidden(database, 'owner', ids, hide)
		const count = (ids: string[], hide: boolean) => repository.countPeoplePhotos(database, 'owner', ids, hide)
		expect(shown()).toEqual({Anna: 3, Ben: 3, Carl: 3})
		expect(hidden()).toEqual({})
		expect(named(false)).toEqual(['Anna', 'Ben'])

		// Nobody's but the account's own
		expect(repository.setPeoplePhotosHidden(database, 'member', [anna], true)).toBe(0)
		expect(listed({hidden: true})).toEqual([])

		// Anna, photos of her with others too. Her name is Hidden's now.
		expect(count([anna], true)).toEqual({count: 3, kept: 0})
		expect(set([anna], true)).toBe(4)
		for (const rebuild of [false, true]) {
			if (rebuild) repository.syncAll(database)
			expect(listed({})).toEqual([4, 5, 6, 8, 9, 10])
			expect(listed({hidden: true})).toEqual([1, 2, 3])
			expect(listed({hidden: true, personIds: [anna]})).toEqual([1, 2, 3])
			expect(shown()).toEqual({Ben: 2, Carl: 3})
			// Only Anna: Ben is in a photo of hers, not hidden himself
			expect(hidden()).toEqual({Anna: 3})
			expect(repository.listHiddenPeople(database, 'owner').map(({cover}) => cover.itemId)).not.toContain(id(4))
			expect(named(false)).toEqual(['Ben'])
			expect(named(true)).toEqual(['Anna', 'Ben'])
		}
		// What was in Trash is hidden when it is restored
		expect(listed({deleted: true})).toEqual([7])
		database.exec('UPDATE entries SET root_id = 1 WHERE content_id = 7')
		repository.syncAll(database)
		expect(listed({hidden: true})).toEqual([1, 2, 3, 7])

		// What she is recognised in later is hidden as her face is placed, and
		// nothing else is
		add(11)
		meet(11, [ANNA, CARL])
		add(12)
		meet(12, [CARL])
		repository.syncAll(database)
		expect(place(11, 12)).toEqual({people: ['owner'], library: ['owner']})
		expect(listed({hidden: true})).toEqual([1, 2, 3, 7, 11])
		// Only the once: brought back by hand, it stays back
		expect(repository.setHidden(database, 'owner', [id(1)], false)).toBe(1)
		expect(place(1, 11, 12)).toEqual({people: [], library: []})
		expect(listed({hidden: true})).toEqual([2, 3, 7, 11])

		// Ben as well, and Anna back: 3 is kept by Ben
		expect(set([ben], true)).toBe(2)
		expect(count([anna], false)).toEqual({count: 3, kept: 1})
		expect(set([anna], false)).toBe(3)
		expect(listed({hidden: true})).toEqual([3, 4, 5])
		// … until both are asked for at once
		expect(set([anna], true)).toBe(4)
		expect(count([anna, ben], false)).toEqual({count: 7, kept: 0})
		expect(set([anna, ben], false)).toBe(7)
		expect(listed({hidden: true})).toEqual([])
		// and what comes next of either is not hidden
		add(13)
		meet(13, [ANNA, BEN])
		repository.syncAll(database)
		expect(place(13)).toEqual({people: ['owner'], library: []})

		// Brought back photo by photo to the last, she is no longer hidden
		set([anna], true)
		repository.setHidden(database, 'owner', [1, 2, 3, 7, 11].map(id), false)
		const hides = () => database.prepare('SELECT hides_photos FROM umbrel.photos_people WHERE id = ?').pluck().get(anna)
		expect(hides()).toBe(1)
		repository.setHidden(database, 'owner', [id(13)], false)
		expect(hides()).toBe(0)

		// Among the people in Hidden is only someone whose photos were hidden:
		// not for being in what was hidden by hand, nor for being hidden from
		// People, and as much hidden from People as not
		repository.setHidden(database, 'owner', [8, 9, 10].map(id), true)
		expect(hidden()).toEqual({})
		repository.changePeople(database, 'owner', {type: 'setHidden', id: carl, hidden: true})
		expect(hidden()).toEqual({})
		set([carl], true)
		// (Anna is in 11 with them, and isn't listed)
		expect(hidden()).toEqual({Carl: 5})
		set([carl], false)
		repository.changePeople(database, 'owner', {type: 'setHidden', id: carl, hidden: false})

		// Merged into someone whose photos are hidden, theirs are hidden too. The
		// other way around nothing is hidden or brought back.
		set([ben], true)
		expect(listed({hidden: true})).toEqual([3, 4, 5, 13])
		repository.changePeople(database, 'owner', {type: 'merge', into: ben, ids: [carl]})
		expect(listed({hidden: true})).toEqual([3, 4, 5, 8, 9, 10, 11, 12, 13])
		repository.changePeople(database, 'owner', {type: 'merge', into: anna, ids: [ben]})
		expect(listed({hidden: true})).toEqual([3, 4, 5, 8, 9, 10, 11, 12, 13])
		expect(hides()).toBe(0)
	} finally {
		database.close()
		durable.close()
		await temporary.destroyRoot()
	}
})
