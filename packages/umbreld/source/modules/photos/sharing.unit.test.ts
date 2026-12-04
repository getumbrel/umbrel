import nodePath from 'node:path'

import BetterSqlite3, {type Database} from 'better-sqlite3'
import {afterEach, expect, test} from 'vitest'

import {migrateFileIndex} from '../files/file-index/migrations.ts'
import temporaryDirectory from '../utilities/temporary-directory.ts'
import {migratePhotos} from './migrations.ts'
import PhotosRepository from './repository.ts'

// Sharing between accounts: what each account's library holds once albums
// and libraries are shared, taken back, left and passed on.

const hash = (value: number) => {
	const buffer = Buffer.alloc(32)
	buffer.writeUInt32BE(value)
	return buffer
}
const id = (value: number) => hash(value).toString('hex')

const cleanups: Array<() => Promise<void>> = []
afterEach(async () => {
	for (const cleanup of cleanups.splice(0)) await cleanup()
})

// A device with these accounts, each with a Home of its own. Photos are
// numbered: photo 7 is the content whose hash is 7, wherever its files are.
async function device(accounts: string[]) {
	const temporary = temporaryDirectory()
	const directory = await temporary.create()
	const database = new BetterSqlite3(':memory:')
	const durablePath = nodePath.join(directory, 'umbrel.db')
	const durable = new BetterSqlite3(durablePath)
	cleanups.push(async () => {
		database.close()
		durable.close()
		await temporary.destroyRoot()
	})
	migratePhotos(durable)
	await migrateFileIndex(database)
	database.prepare('ATTACH DATABASE ? AS umbrel').run(durablePath)
	database.pragma('foreign_keys = ON')
	const roots = new Map<string, number>()
	const addRoot = (account: string) => {
		const rootId = roots.size + 1
		database
			.prepare(
				`INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
				VALUES (?, ?, ?, ?, 'home', 1, 1, 1)`,
			)
			.run(rootId, `/Users/${account}`, `/data/${account}`, account)
		roots.set(account, rootId)
	}
	accounts.forEach(addRoot)
	const repository = new PhotosRepository()
	let nextInode = 1000
	const f = {
		database,
		repository,
		addRoot,
		// Puts photos in an account's Home, under names that say whose they are
		add(account: string, ...photos: number[]) {
			for (const photo of photos) {
				database
					.prepare('INSERT INTO contents(id, blake3, size, created_at) VALUES (?, ?, 100, 1) ON CONFLICT DO NOTHING')
					.run(photo, hash(photo))
				database
					.prepare(
						`INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms, hidden,
							thumbnail_identity_kind, content_id, device, inode, modified_ns, ctime_ns)
						VALUES (?, ?, ?, 'file', 100, 5, 0, 'content', ?, 1, ?, '5000000', '6000000')`,
					)
					.run(roots.get(account), `secret-${account}/${photo}.jpg`, `${photo}.jpg`, photo, String(nextInode++))
				database
					.prepare(
						`INSERT INTO media_metadata(content_id, state, kind, taken_at, width, height, updated_at)
						VALUES (?, 'ready', 'photo', ?, 100, 50, 1) ON CONFLICT DO NOTHING`,
					)
					.run(photo, photo * 1000)
			}
		},
		delete(account: string, photo: number) {
			database
				.prepare('DELETE FROM entries WHERE root_id = ? AND relative_path = ?')
				.run(roots.get(account), `secret-${account}/${photo}.jpg`)
		},
		// What an account's library lists, as photo numbers: `photo@via` for
		// what someone else shares
		library(account: string, filter = {}) {
			return repository
				.listItems(database, account, filter, undefined, 500)
				.items.map((item) => `${Buffer.from(item.id, 'hex').readUInt32BE()}${item.sharedBy ? `@${item.sharedBy}` : ''}`)
				.sort((left, right) => Number.parseInt(left) - Number.parseInt(right))
		},
		share(account: string, change: Parameters<PhotosRepository['changeSharing']>[2]) {
			return repository.changeSharing(database, account, change)?.sort()
		},
		album(account: string, name: string, ...photos: number[]) {
			return repository.createAlbum(database, account, name, photos.map(id)).id
		},
	}
	repository.syncAll(database)
	return f
}

test('a shared library joins the library of the one it is shared with, and of no one else', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1, 2, 3)
	f.add('bob', 10)
	expect(f.library('bob')).toEqual(['10'])

	expect(f.share('alice', {type: 'shareLibrary', accountId: 'bob'})).toEqual(['alice', 'bob'])
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '3@alice', '10'])
	expect(f.library('carol')).toEqual([])
	expect(f.library('alice')).toEqual(['1', '2', '3'])
	// Nothing new to share twice
	expect(f.share('alice', {type: 'shareLibrary', accountId: 'bob'})).toBeUndefined()

	// "Only mine" hides what is shared, and the summary counts both
	expect(f.library('bob', {mine: true})).toEqual(['10'])
	expect(f.repository.summary(f.database, 'bob').counts).toMatchObject({items: 4, photos: 4, shared: 3})
	// ... and so does the summary, which still says how much is shared
	expect(f.repository.summary(f.database, 'bob', true).counts).toMatchObject({items: 1, photos: 1, shared: 3})
	// Storage is of an account's own files alone
	expect(f.repository.summary(f.database, 'bob').sizeBytes).toBe(100)
	expect(f.repository.librarySharing(f.database, 'alice')).toEqual({sharedWith: ['bob'], sharedBy: []})
	expect(f.repository.librarySharing(f.database, 'bob')).toEqual({sharedWith: [], sharedBy: ['alice']})

	// What the sharer adds arrives, what they delete goes
	f.add('alice', 4)
	f.delete('alice', 1)
	expect(f.library('bob')).toEqual(['2@alice', '3@alice', '4@alice', '10'])

	// Taken back, it is gone at once
	expect(f.share('alice', {type: 'unshareLibrary', accountId: 'bob'})).toEqual(['alice', 'bob'])
	expect(f.library('bob')).toEqual(['10'])
	expect(
		f.database.prepare('SELECT COUNT(*) FROM photos_library_items WHERE shared_owner_id IS NOT NULL').pluck().get(),
	).toBe(0)
})

test('what is shared never says where its owner keeps it', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice'])

	const detail = f.repository.getItem(f.database, 'bob', id(1))!
	expect(detail).toMatchObject({id: id(1), fileName: '1.jpg', sharedBy: 'alice', source: {accountId: 'alice'}})
	expect(detail.path).toBeUndefined()
	expect(JSON.stringify(detail)).not.toContain('secret')
	expect(JSON.stringify(f.repository.listItems(f.database, 'bob', {}, undefined, 10))).not.toContain('secret')
	const rows = f.database
		.prepare("SELECT * FROM photos_library_items WHERE account_id = 'bob' AND shared_owner_id IS NOT NULL")
		.all()
	expect(rows).toHaveLength(1)
	expect(JSON.stringify(rows)).not.toContain('secret')
	const locations = f.database
		.prepare("SELECT * FROM photos_library_locations WHERE account_id = 'bob' AND shared_owner_id IS NOT NULL")
		.all()
	expect(locations).toHaveLength(1)
	expect(JSON.stringify(locations)).not.toContain('secret')

	// To read it, the file is found where its owner has it, as its owner,
	// by the revision the index knows it at
	expect(f.repository.resolveItems(f.database, 'bob', [id(1)])).toEqual([
		{
			id: id(1),
			path: '/Users/alice/secret-alice/1.jpg',
			modifiedMs: 5,
			owner: {accountId: 'alice', revision: {inode: '1000', size: 100, modifiedNs: '5000000', ctimeNs: '6000000'}},
		},
	])
	expect(f.repository.resolveItems(f.database, 'alice', [id(1)])).toEqual([
		{id: id(1), path: '/Users/alice/secret-alice/1.jpg', modifiedMs: 5},
	])
	// Not shared with them, it is not found at all
	f.share('alice', {type: 'unshareLibrary', accountId: 'bob'})
	expect(f.repository.resolveItems(f.database, 'bob', [id(1)])).toEqual([])
	expect(f.repository.getItem(f.database, 'bob', id(1))).toBeUndefined()
})

test('albums someone shares come first, the latest to arrive before the rest', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	f.add('bob', 10)
	f.add('carol', 20)
	const own = f.album('bob', 'Mine', 10)
	const first = f.album('alice', 'From Alice', 1)
	const second = f.album('carol', 'From Carol', 20)
	f.share('alice', {type: 'shareAlbum', albumId: first, accountId: 'bob'})
	// (Arriving is told apart to the millisecond)
	f.database.prepare('UPDATE umbrel.photos_album_members SET added_at = added_at - 1000').run()
	f.share('carol', {type: 'shareAlbum', albumId: second, accountId: 'bob'})

	const albums = f.repository.listAlbums(f.database, 'bob')
	expect(albums.map((album) => album.id)).toEqual([second, first, own])
	expect(albums.map((album) => album.joinedAt !== undefined)).toEqual([true, true, false])
	// … for whoever they are shared with: to their owners they are albums like any other
	expect(f.repository.listAlbums(f.database, 'alice')[0]!.joinedAt).toBeUndefined()
})

test('a shared album is in the albums and the library of everyone it is shared with', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1, 2, 3)
	f.add('bob', 10, 11)
	const album = f.album('alice', 'Trip', 1, 2)

	expect(f.repository.listAlbums(f.database, 'bob')).toEqual([])
	expect(f.share('alice', {type: 'shareAlbum', albumId: album, accountId: 'bob'})).toEqual(['alice', 'bob'])
	// Only what is in the album: not the rest of the library
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '10', '11'])
	expect(f.library('bob', {albumIds: [album]})).toEqual(['1@alice', '2@alice'])
	expect(f.library('carol')).toEqual([])
	expect(f.repository.listAlbums(f.database, 'bob')).toMatchObject([
		{id: album, name: 'Trip', count: 2, ownerId: 'alice', sharedWith: ['bob'], sharedWithEveryone: false},
	])
	expect(f.repository.listAlbums(f.database, 'alice')).toMatchObject([
		{id: album, count: 2, ownerId: 'alice', sharedWith: ['bob']},
	])

	// Everyone in it can add to it, and what they add is everyone's to see
	expect(f.repository.addAlbumItems(f.database, 'bob', album, [id(10)])).toBe(1)
	expect(f.library('alice')).toEqual(['1', '2', '3', '10@bob'])
	expect(f.library('alice', {albumIds: [album]})).toEqual(['1', '2', '10@bob'])
	expect(f.repository.listAlbums(f.database, 'alice')[0]!.count).toBe(3)
	// ... and no one who is not in it
	expect(f.repository.addAlbumItems(f.database, 'carol', album, [id(1)])).toBe(0)
	// Only its owner renames it, deletes it or says who it is shared with
	expect(f.repository.renameAlbum(f.database, 'bob', album, 'Mine now')).toBe(0)
	expect(f.repository.deleteAlbum(f.database, 'bob', album)).toBe(0)
	expect(f.share('bob', {type: 'shareAlbum', albumId: album, accountId: 'carol'})).toBeUndefined()
	expect(f.share('bob', {type: 'unshareAlbum', albumId: album, accountId: 'bob'})).toBeUndefined()
	expect(f.library('carol')).toEqual([])

	// Anyone takes out what they added. Only its owner takes out anything.
	expect(f.repository.removeAlbumItems(f.database, 'bob', album, [id(1)])).toBe(0)
	expect(f.library('bob', {albumIds: [album]})).toEqual(['1@alice', '2@alice', '10'])
	expect(f.repository.removeAlbumItems(f.database, 'alice', album, [id(10)])).toBe(1)
	expect(f.library('alice')).toEqual(['1', '2', '3'])
	f.repository.addAlbumItems(f.database, 'bob', album, [id(11)])
	expect(f.repository.removeAlbumItems(f.database, 'bob', album, [id(11)])).toBe(1)
	expect(f.library('alice')).toEqual(['1', '2', '3'])

	// Deleted, it is gone for everyone
	f.repository.addAlbumItems(f.database, 'bob', album, [id(10)])
	expect(f.library('alice')).toEqual(['1', '2', '3', '10@bob'])
	expect(f.repository.deleteAlbum(f.database, 'alice', album)).toBe(1)
	expect(f.library('bob')).toEqual(['10', '11'])
	expect(f.library('alice')).toEqual(['1', '2', '3'])
	expect(f.repository.listAlbums(f.database, 'bob')).toEqual([])
})

test('leaving gives up a share until it is shared again, and takes one’s photos out', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1)
	f.add('bob', 10)
	const album = f.album('alice', 'Trip', 1)
	f.share('alice', {type: 'shareAlbum', albumId: album, accountId: 'bob'})
	f.repository.addAlbumItems(f.database, 'bob', album, [id(10)])
	expect(f.library('alice')).toEqual(['1', '10@bob'])

	expect(f.share('bob', {type: 'leaveAlbum', albumId: album})).toEqual(['alice', 'bob'])
	expect(f.library('bob')).toEqual(['10'])
	expect(f.library('alice')).toEqual(['1'])
	expect(f.repository.listAlbums(f.database, 'bob')).toEqual([])
	expect(f.repository.listAlbums(f.database, 'alice')).toMatchObject([{count: 1, sharedWith: []}])
	// There is nothing to leave twice, and an owner does not leave their own
	expect(f.share('bob', {type: 'leaveAlbum', albumId: album})).toBeUndefined()
	expect(f.share('alice', {type: 'leaveAlbum', albumId: album})).toBeUndefined()
	// Shared again, it is back, without what they had added
	f.share('alice', {type: 'shareAlbum', albumId: album, accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice', '10'])
	expect(f.library('alice')).toEqual(['1'])

	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	f.share('alice', {type: 'unshareAlbum', albumId: album, accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice', '10'])
	expect(f.share('bob', {type: 'leaveLibrary', ownerId: 'alice'})).toEqual(['alice', 'bob'])
	expect(f.library('bob')).toEqual(['10'])
	expect(f.repository.librarySharing(f.database, 'alice')).toEqual({sharedWith: [], sharedBy: []})
})

test('an album shared with everyone is shared with each account there is and each one made after', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	const album = f.album('alice', 'Family', 1)
	const everyone = ['alice', 'bob', 'carol']
	expect(f.share('alice', {type: 'setAlbumEveryone', albumId: album, everyone: true, accountIds: everyone})).toEqual(
		everyone,
	)
	expect(f.library('bob')).toEqual(['1@alice'])
	expect(f.library('carol')).toEqual(['1@alice'])
	expect(f.repository.listAlbums(f.database, 'alice')).toMatchObject([
		{sharedWith: ['bob', 'carol'], sharedWithEveryone: true},
	])

	// Someone who leaves stays out, with everyone still on
	f.share('carol', {type: 'leaveAlbum', albumId: album})
	expect(f.library('carol')).toEqual([])

	// An account made later is in it from the start: its rows come first, its Home after
	expect(f.repository.addAccount(f.database, 'dave')).toBe(1)
	expect(f.library('dave')).toEqual([])
	f.addRoot('dave')
	expect(f.library('dave')).toEqual(['1@alice'])
	expect(f.repository.listAlbums(f.database, 'dave')).toMatchObject([{id: album, ownerId: 'alice'}])

	// Rows of an account that was never made are taken back at startup
	expect(f.repository.addAccount(f.database, 'never')).toBe(1)
	expect(f.repository.pruneSharingAccounts(f.database, ['alice', 'bob', 'carol', 'dave'])).toBe(1)
	expect(f.repository.listAlbums(f.database, 'alice')[0]!.sharedWith).toEqual(['bob', 'dave'])

	// Turned off, whoever is in it stays, and no one new is added
	expect(
		f.share('alice', {type: 'setAlbumEveryone', albumId: album, everyone: false, accountIds: everyone}),
	).toBeDefined()
	expect(f.library('bob')).toEqual(['1@alice'])
	expect(f.repository.addAccount(f.database, 'erin')).toBe(0)
})

test('a photo can be shared on by anyone who can see it, for as long as they can', async () => {
	const f = await device(['alice', 'bob', 'carol', 'dave'])
	f.add('alice', 1, 2)
	const trip = f.album('alice', 'Trip', 1, 2)
	f.share('alice', {type: 'shareAlbum', albumId: trip, accountId: 'bob'})

	// Bob puts one of Alice's photos in an album of his own and shares it with Carol
	const picks = f.album('bob', 'Picks', 1)
	f.share('bob', {type: 'shareAlbum', albumId: picks, accountId: 'carol'})
	expect(f.library('carol')).toEqual(['1@bob'])
	// ... who passes it on to Dave
	const more = f.album('carol', 'More', 1)
	f.share('carol', {type: 'shareAlbum', albumId: more, accountId: 'dave'})
	expect(f.library('dave')).toEqual(['1@carol'])
	// The file is read as its owner's, whoever it came by
	expect(f.repository.resolveItems(f.database, 'dave', [id(1)])[0]!.owner!.accountId).toBe('alice')
	// Carol was never shown photo 2, and cannot share it
	f.repository.addAlbumItems(f.database, 'carol', more, [id(2)])
	expect(f.library('dave')).toEqual(['1@carol'])

	// Alice takes the album back from Bob: everyone down the line loses it at once
	f.share('alice', {type: 'unshareAlbum', albumId: trip, accountId: 'bob'})
	expect(f.library('bob')).toEqual([])
	expect(f.library('carol')).toEqual([])
	expect(f.library('dave')).toEqual([])
	// Their albums are still there, and empty
	expect(
		f.repository
			.listAlbums(f.database, 'carol')
			.map(({id, count}) => ({id, count}))
			.sort((left, right) => left.id.localeCompare(right.id)),
	).toEqual([more, picks].sort().map((id) => ({id, count: 0})))
	expect(f.library('carol', {albumIds: [picks]})).toEqual([])

	// Shared again, the photo is back where it was put
	f.share('alice', {type: 'shareAlbum', albumId: trip, accountId: 'bob'})
	expect(f.library('carol')).toEqual(['1@bob'])
	expect(f.library('dave')).toEqual(['1@carol'])
	expect(f.library('carol', {albumIds: [picks]})).toEqual(['1@bob'])

	// Deleted by its owner, it is gone for everyone
	f.delete('alice', 1)
	expect(f.library('bob')).toEqual(['2@alice'])
	expect(f.library('carol')).toEqual([])
	expect(f.library('dave')).toEqual([])
})

test('two accounts sharing with each other do not keep alive what its owner took back', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	const trip = f.album('alice', 'Trip', 1)
	f.share('alice', {type: 'shareAlbum', albumId: trip, accountId: 'bob'})
	// Bob and Carol each put it in an album shared with the other
	const bobs = f.album('bob', 'Bob', 1)
	f.share('bob', {type: 'shareAlbum', albumId: bobs, accountId: 'carol'})
	const carols = f.album('carol', 'Carol', 1)
	f.share('carol', {type: 'shareAlbum', albumId: carols, accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice'])
	expect(f.library('carol')).toEqual(['1@bob'])

	f.share('alice', {type: 'unshareAlbum', albumId: trip, accountId: 'bob'})
	expect(f.library('bob')).toEqual([])
	expect(f.library('carol')).toEqual([])
})

test('a shared library passes on its owner’s photos only', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	f.add('bob', 10)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	f.share('bob', {type: 'shareLibrary', accountId: 'carol'})
	expect(f.library('bob')).toEqual(['1@alice', '10'])
	expect(f.library('carol')).toEqual(['10@bob'])

	// By an album, Bob shares on what Alice shares with him ...
	const album = f.album('bob', 'For Carol', 1, 10)
	f.share('bob', {type: 'shareAlbum', albumId: album, accountId: 'carol'})
	expect(f.library('carol')).toEqual(['1@bob', '10@bob'])
	// ... for as long as she does
	f.share('alice', {type: 'unshareLibrary', accountId: 'bob'})
	expect(f.library('carol')).toEqual(['10@bob'])
	expect(f.library('carol', {albumIds: [album]})).toEqual(['10@bob'])
})

test('a photo in both libraries shows once, as one’s own', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2)
	f.add('bob', 2)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice', '2'])
	expect(f.repository.getItem(f.database, 'bob', id(2))!.path).toBe('/Users/bob/secret-bob/2.jpg')

	// A copy saved of what is shared takes its place, and stays when the sharing ends
	f.add('bob', 1)
	expect(f.library('bob')).toEqual(['1', '2'])
	expect(f.repository.summary(f.database, 'bob').counts).toMatchObject({items: 2, shared: 0})
	f.share('alice', {type: 'unshareLibrary', accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1', '2'])

	// Their own copy deleted while it is still shared, the shared one is back
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	f.delete('bob', 2)
	expect(f.library('bob')).toEqual(['1', '2@alice'])
})

test('a photo two people added to an album shows once, and leaves with whoever is left holding it', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	f.add('bob', 1)
	const album = f.album('alice', 'Trip')
	f.share('alice', {type: 'shareAlbum', albumId: album, accountId: 'bob'})
	f.share('alice', {type: 'shareAlbum', albumId: album, accountId: 'carol'})
	f.repository.addAlbumItems(f.database, 'alice', album, [id(1)])
	f.repository.addAlbumItems(f.database, 'bob', album, [id(1)])
	expect(f.library('carol')).toEqual(['1@alice'])
	expect(f.library('carol', {albumIds: [album]})).toEqual(['1@alice'])
	expect(f.repository.listAlbums(f.database, 'carol')[0]!.count).toBe(1)

	// Bob takes his out: Alice's is still there, so nothing has left the album
	expect(f.repository.removeAlbumItems(f.database, 'bob', album, [id(1)])).toBe(0)
	expect(f.library('carol')).toEqual(['1@alice'])
	// The album's owner takes it out for both: the one photo is gone from it
	f.repository.addAlbumItems(f.database, 'bob', album, [id(1)])
	expect(f.repository.removeAlbumItems(f.database, 'alice', album, [id(1)])).toBe(1)
	expect(f.library('carol')).toEqual([])
})

test('a favourite is one’s own, of one’s own or of what is shared', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	expect(f.repository.setFavorite(f.database, 'bob', [id(1)], true)).toBe(1)
	expect(f.library('bob', {favorite: true})).toEqual(['1@alice'])
	expect(f.library('alice', {favorite: true})).toEqual([])
	expect(f.repository.summary(f.database, 'bob').counts.favorites).toBe(1)
	expect(f.repository.summary(f.database, 'alice').counts.favorites).toBe(0)
})

test('what is hidden is shared with no one, and what is shared is hidden for oneself alone', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1, 2, 3)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	const trip = f.album('alice', 'Trip', 1, 2)
	f.share('alice', {type: 'shareAlbum', albumId: trip, accountId: 'carol'})
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '3@alice'])
	expect(f.library('carol')).toEqual(['1@alice', '2@alice'])

	// Alice hides one: it leaves everyone she shared it with, however she did
	expect(f.repository.setHidden(f.database, 'alice', [id(1)], true)).toBe(1)
	expect(f.library('alice')).toEqual(['2', '3'])
	expect(f.library('alice', {hidden: true})).toEqual(['1'])
	expect(f.library('bob')).toEqual(['2@alice', '3@alice'])
	expect(f.library('bob', {hidden: true})).toEqual([])
	expect(f.library('carol')).toEqual(['2@alice'])
	expect(f.library('carol', {albumIds: [trip]})).toEqual(['2@alice'])
	expect(f.repository.listAlbums(f.database, 'carol')[0]!.count).toBe(1)
	// ... who can no longer read it, even with Hidden open, and have nothing hidden
	expect(f.repository.resolveItems(f.database, 'bob', [id(1)], true)).toEqual([])
	expect(f.repository.hasHidden(f.database, 'bob')).toBe(false)
	expect(
		f.database.prepare('SELECT COUNT(*) FROM photos_library_items WHERE content_hash = ?').pluck().get(hash(1)),
	).toBe(1)

	// Brought back, it is where it was for everyone
	expect(f.repository.setHidden(f.database, 'alice', [id(1)], false)).toBe(1)
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '3@alice'])
	expect(f.library('carol', {albumIds: [trip]})).toEqual(['1@alice', '2@alice'])

	// Bob hides one of Alice's for himself: it is still hers, and still Carol's
	expect(f.repository.setHidden(f.database, 'bob', [id(2)], true)).toBe(1)
	expect(f.library('bob')).toEqual(['1@alice', '3@alice'])
	expect(f.library('bob', {hidden: true})).toEqual(['2@alice'])
	expect(f.repository.hasHidden(f.database, 'bob')).toBe(true)
	expect(f.repository.hasHidden(f.database, 'alice')).toBe(false)
	expect(f.library('alice')).toEqual(['1', '2', '3'])
	expect(f.library('carol')).toEqual(['1@alice', '2@alice'])
	expect(f.repository.summary(f.database, 'bob').counts).toMatchObject({items: 2, shared: 2})
	// … nor does her source count it for him: nothing says how much is hidden
	expect(f.repository.listSources(f.database, 'bob').find(({type}) => type === 'account')!.stats.photos).toBe(2)
	// Its file is his to read only with Hidden open, and as hers
	expect(f.repository.resolveItems(f.database, 'bob', [id(2)])).toEqual([])
	expect(f.repository.resolveItems(f.database, 'bob', [id(2)], true)[0]!.owner!.accountId).toBe('alice')
	// It stays hidden for him while what she shares is worked out again
	f.add('alice', 4)
	expect(f.library('bob')).toEqual(['1@alice', '3@alice', '4@alice'])
	expect(f.library('bob', {hidden: true})).toEqual(['2@alice'])
	expect(f.repository.setHidden(f.database, 'bob', [id(2)], false)).toBe(1)
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '3@alice', '4@alice'])
})

test('what someone hides is no longer passed on by them', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	f.add('carol', 2)
	const trip = f.album('alice', 'Trip', 1)
	f.share('alice', {type: 'shareAlbum', albumId: trip, accountId: 'bob'})
	const picks = f.album('bob', 'Picks', 1)
	f.share('bob', {type: 'shareAlbum', albumId: picks, accountId: 'carol'})
	expect(f.library('carol')).toEqual(['1@bob', '2'])

	// Bob hides what he passed on: Carol loses it, Alice does not
	expect(f.repository.setHidden(f.database, 'bob', [id(1)], true)).toBe(1)
	expect(f.library('carol')).toEqual(['2'])
	expect(f.library('carol', {albumIds: [picks]})).toEqual([])
	expect(f.library('alice')).toEqual(['1'])
	expect(f.repository.setHidden(f.database, 'bob', [id(1)], false)).toBe(1)
	expect(f.library('carol', {albumIds: [picks]})).toEqual(['1@bob'])

	// What two people have copies of leaves the album for the one who did not
	// add it once whoever added it hides theirs
	f.add('bob', 2)
	f.repository.addAlbumItems(f.database, 'bob', picks, [id(2)])
	expect(f.library('carol', {albumIds: [picks]})).toEqual(['1@bob', '2'])
	expect(f.repository.setHidden(f.database, 'bob', [id(2)], true)).toBe(1)
	expect(f.library('carol', {albumIds: [picks]})).toEqual(['1@bob'])
	expect(f.library('carol')).toEqual(['1@bob', '2'])
})

test('each account sharing with one is a source of theirs', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1, 2)
	f.add('carol', 20)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	const album = f.album('carol', 'Carol', 20)
	f.share('carol', {type: 'shareAlbum', albumId: album, accountId: 'bob'})

	const sources = f.repository.listSources(f.database, 'bob').filter(({type}) => type === 'account')
	expect(sources).toMatchObject([
		{
			id: 'account:alice',
			accountId: 'alice',
			sharesLibrary: true,
			stats: {photos: 2, videos: 0, sizeBytes: 0},
		},
		{
			id: 'account:carol',
			accountId: 'carol',
			sharesLibrary: false,
			stats: {photos: 1, videos: 0, sizeBytes: 0},
		},
	])
	expect(f.library('bob', {sourceIds: ['account:alice']})).toEqual(['1@alice', '2@alice'])
	expect(f.library('bob', {sourceIds: ['account:carol']})).toEqual(['20@carol'])
	expect(f.repository.listSources(f.database, 'alice').filter(({type}) => type === 'account')).toEqual([])
})

test('faces found in what is no longer shared are forgotten, and kept in what still is', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2)
	f.add('bob', 2)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	const face = f.database.prepare('INSERT INTO umbrel.photos_faces(account_id, content_hash, face) VALUES (?, ?, 0)')
	face.run('bob', hash(1))
	face.run('bob', hash(2))
	face.run('alice', hash(1))
	f.share('alice', {type: 'unshareLibrary', accountId: 'bob'})
	expect(f.database.prepare('SELECT account_id, content_hash FROM umbrel.photos_faces ORDER BY 1, 2').all()).toEqual([
		{account_id: 'alice', content_hash: hash(1)},
		{account_id: 'bob', content_hash: hash(2)},
	])
})

test('deleting an account takes away what it shared and what it was given', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1)
	f.add('bob', 10, 11)
	const bobs = f.album('bob', 'Bob', 10)
	f.share('bob', {type: 'shareAlbum', albumId: bobs, accountId: 'alice'})
	f.share('bob', {type: 'shareAlbum', albumId: bobs, accountId: 'carol'})
	f.share('bob', {type: 'shareLibrary', accountId: 'carol'})
	const alices = f.album('alice', 'Alice', 1)
	f.share('alice', {type: 'shareAlbum', albumId: alices, accountId: 'bob'})
	f.share('alice', {type: 'shareAlbum', albumId: alices, accountId: 'carol'})
	f.repository.addAlbumItems(f.database, 'bob', alices, [id(11)])
	expect(f.library('alice')).toEqual(['1', '10@bob', '11@bob'])
	expect(f.library('carol')).toEqual(['1@alice', '10@bob', '11@bob'])
	// What the dialog that deletes an account says goes with it
	expect(f.repository.accountSharing(f.database, 'bob')).toEqual({albums: 1, libraries: 1})
	expect(f.repository.accountSharing(f.database, 'carol')).toEqual({albums: 0, libraries: 0})

	// Its files go from the index first, then the account from Photos
	f.database.prepare("DELETE FROM index_roots WHERE owner_id = 'bob'").run()
	f.repository.removeAccount(f.database, 'bob')
	expect(f.repository.syncChangedContents(f.database).sort()).toEqual(['alice', 'carol'])
	expect(f.library('alice')).toEqual(['1'])
	expect(f.library('carol')).toEqual(['1@alice'])
	expect(f.repository.listAlbums(f.database, 'alice')).toMatchObject([{id: alices, count: 1, sharedWith: ['carol']}])
	expect(f.repository.listAlbums(f.database, 'carol')).toMatchObject([{id: alices}])
	for (const table of ['photos_album_members', 'photos_album_items', 'photos_library_shares', 'photos_albums']) {
		const column =
			table === 'photos_album_items' ? 'added_by' : table === 'photos_library_shares' ? 'owner_id' : 'account_id'
		expect(f.database.prepare(`SELECT COUNT(*) FROM umbrel.${table} WHERE ${column} = 'bob'`).pluck().get()).toBe(0)
	}
	expect(
		f.database.prepare("SELECT COUNT(*) FROM photos_library_items WHERE shared_owner_id = 'bob'").pluck().get(),
	).toBe(0)
})

test('rebuilding the library from nothing gives everyone the same as before', async () => {
	const f = await device(['alice', 'bob', 'carol'])
	f.add('alice', 1, 2)
	f.add('bob', 10)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	const album = f.album('bob', 'Picks', 1, 10)
	f.share('bob', {type: 'shareAlbum', albumId: album, accountId: 'carol'})
	const everything = (database: Database) =>
		database.prepare('SELECT * FROM photos_library_items ORDER BY account_id, root_kind, content_hash').all()
	const before = everything(f.database)
	expect(f.library('carol')).toEqual(['1@bob', '10@bob'])

	const rebuild = () => {
		f.database.exec('DELETE FROM photos_library_items; DELETE FROM photos_library_locations')
		f.database.exec('UPDATE main.photos_read_model_state SET initialized = 0 WHERE id = 1')
		f.repository.syncAll(f.database)
	}
	rebuild()
	expect(everything(f.database)).toEqual(before)

	// A grant taken back that the stored library never heard of leaves nothing behind
	f.database.exec('DELETE FROM umbrel.photos_library_shares; DELETE FROM umbrel.photos_album_members')
	f.database.exec('DELETE FROM umbrel.photos_read_model_dirty_shares')
	f.database.exec('UPDATE main.photos_read_model_state SET initialized = 0 WHERE id = 1')
	f.repository.syncAll(f.database)
	expect(f.library('bob')).toEqual(['10'])
	expect(f.library('carol')).toEqual([])
})

test('an account with no one sharing anything stores nothing more than before', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2)
	f.album('alice', 'Trip', 1)
	expect(f.library('alice')).toEqual(['1', '2'])
	expect(
		f.database.prepare('SELECT COUNT(*) FROM photos_library_items WHERE shared_owner_id IS NOT NULL').pluck().get(),
	).toBe(0)
	// Nothing is written down to be worked out for sharing either
	f.add('alice', 3)
	f.repository.syncPendingChanges(f.database)
	for (const schema of ['main', 'umbrel']) {
		expect(f.database.prepare(`SELECT COUNT(*) FROM ${schema}.photos_read_model_dirty_shares`).pluck().get()).toBe(0)
	}
})

test('a Live Photo’s clip is its owner’s, from Home for what is shared and from where one’s own is', async () => {
	const f = await device(['alice', 'bob'])
	// Three Live Photos of Alice's: 1 + 2 in her Home, 3 + 4 in her Trash,
	// and 5 in her Home with a clip (6) that is only beside its copy in her Trash
	f.add('alice', 1, 2, 3, 4, 5, 6)
	f.database.exec(`
		UPDATE media_metadata SET kind = 'video', duration_ms = 3000 WHERE content_id IN (2, 4, 6);
		UPDATE media_metadata SET live_identifier = 'pair-' || ((content_id + 1) / 2);
		INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
		VALUES (50, '/Trash', '/data/trash-alice', 'alice', 'trash', 1, 1, 1);
		UPDATE entries SET root_id = 50 WHERE content_id IN (3, 4, 6);
		INSERT INTO entries(root_id, relative_path, name, type, size, modified_ms, hidden,
			thumbnail_identity_kind, content_id, device, inode, modified_ns, ctime_ns)
		VALUES (50, 'secret-alice/5.jpg', '5.jpg', 'file', 100, 5, 0, 'content', 5, 1, '9005', '5000000', '6000000');
	`)
	f.repository.syncAll(f.database)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice', '5@alice'])
	const clip = (account: string, still: number) => f.repository.resolveLiveCompanion(f.database, account, id(still))

	// Whichever is asked for first, on the one connection: what is shared ...
	expect(clip('bob', 1)).toMatchObject({
		id: id(2),
		path: '/Users/alice/secret-alice/2.jpg',
		owner: {accountId: 'alice'},
	})
	// ... then one's own in the Trash, which has its clip there ...
	expect(clip('alice', 3)).toMatchObject({id: id(4), path: '/Trash/secret-alice/4.jpg'})
	expect(clip('alice', 3)).not.toHaveProperty('owner')
	// ... then what is shared again: never a clip out of its owner's Trash
	expect(clip('bob', 5)).toBeUndefined()
	expect(clip('bob', 3)).toBeUndefined()
	expect(clip('alice', 5)).toMatchObject({id: id(6)})
	expect(clip('bob', 1)).toMatchObject({id: id(2)})
})

test('working out again what is shared writes only the rows that differ', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2, 3)
	f.add('bob', 10)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	const everything = () => {
		f.database.exec('UPDATE main.photos_read_model_state SET initialized = 0')
		f.repository.syncAll(f.database)
	}
	for (const table of ['photos_library_items', 'photos_library_locations']) {
		const rows = () =>
			f.database
				.prepare(
					`SELECT rowid, * FROM ${table} WHERE account_id = 'bob' AND shared_owner_id = 'alice' ORDER BY content_hash`,
				)
				.all() as Array<Record<string, unknown>>
		const before = rows()
		expect(before).toHaveLength(3)

		// Everything rebuilt with nothing changed: the rows are the ones there were
		everything()
		expect(rows()).toEqual(before)

		// One of Alice's photos changes size: Bob's row for it is hers again,
		// and the others are left alone, as is everything that says nothing of sizes
		f.database.prepare('UPDATE entries SET size = 250 WHERE content_id = 2').run()
		everything()
		const after = rows()
		if (table === 'photos_library_locations') expect(after).toEqual(before)
		else {
			expect(after.filter((row) => before.some((kept) => kept.rowid === row.rowid))).toEqual([before[0], before[2]])
			expect(after.find((row) => !before.some((kept) => kept.rowid === row.rowid))).toMatchObject({
				content_hash: hash(2),
				size: 250,
			})
		}
		f.database.prepare('UPDATE entries SET size = 100 WHERE content_id = 2').run()
		everything()
	}
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '3@alice', '10'])
})

test('a source of one’s own counts what is one’s own, and nothing someone else shares', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2)
	f.add('bob', 1, 10)
	// Bob's copy of photo 1 is in his Trash: what he sees of it is Alice's
	f.database.exec(`
		INSERT INTO index_roots(id, virtual_path, system_path, owner_id, kind, search_enabled, created_at, updated_at)
		VALUES (60, '/Users/bob/Trash', '/data/trash-bob', 'bob', 'trash', 1, 1, 1);
		UPDATE entries SET root_id = 60 WHERE content_id = 1 AND root_id = (SELECT id FROM index_roots WHERE virtual_path = '/Users/bob');
	`)
	f.repository.syncAll(f.database)
	f.share('alice', {type: 'shareLibrary', accountId: 'bob'})
	expect(f.library('bob')).toEqual(['1@alice', '2@alice', '10'])
	const sources = f.repository.listSources(f.database, 'bob')
	expect(sources.map(({type, stats}) => [type, stats])).toEqual([
		['umbrel', {photos: 1, videos: 0, sizeBytes: 100}],
		['account', {photos: 2, videos: 0, sizeBytes: 0}],
	])
	expect(f.repository.summary(f.database, 'bob')).toMatchObject({
		sizeBytes: 100,
		counts: {items: 3, shared: 2, deleted: 1},
	})
})

test('a few new photos are put in a library without reading the rest of it', async () => {
	const f = await device(['alice', 'bob'])
	f.add('alice', 1, 2, 3)
	f.repository.syncChangedContents(f.database)

	// The statements that take a changed content's rows out of the library
	// before the new ones go in, as a fresh repository prepares them
	const removals: string[] = []
	const prepare = f.database.prepare.bind(f.database)
	f.database.prepare = ((sql: string) => {
		if (/^\s*DELETE FROM photos_library_(items|locations)\b/.test(sql) && sql.includes('photos_stage_hashes')) {
			removals.push(sql)
		}
		return prepare(sql)
	}) as Database['prepare']
	const repository = new PhotosRepository()
	f.add('alice', 4)
	repository.syncChangedContents(f.database)
	f.database.prepare = prepare
	expect(f.library('alice')).toStrictEqual(['1', '2', '3', '4'])

	// Each finds the rows by the account and the content, and visits no others
	expect(removals).toHaveLength(2)
	for (const sql of removals) {
		const plan = f.database.prepare(`EXPLAIN QUERY PLAN ${sql}`).all('alice') as Array<{detail: string}>
		expect(plan[0]!.detail).toMatch(
			/^SEARCH photos_library_\w+ USING INDEX \w+_key \(account_id=\? AND content_hash=\?\)$/,
		)
	}
})
