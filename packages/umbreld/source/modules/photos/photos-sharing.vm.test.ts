import nodePath from 'node:path'

import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from 'vitest'
import AdmZip from 'adm-zip'
import fse from 'fs-extra'
import got from 'got'
import pRetry from 'p-retry'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

type BrowserSession = {token: string; cookies: string[]}

// Sharing between accounts, through what a browser calls: the owner and three
// members on one device, each with photos of their own.
describe('Photos sharing between accounts', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false

	const OWNER = '0'
	const ownerPassword = 'moneyprintergobrrr'
	const memberPassword = 'passwordpassword'
	const fixturePath = nodePath.resolve(__dirname, '../files/fixtures/thumbnails/master-lossless-image.png')
	let image: Buffer
	// PNG decoders ignore trailing bytes, while the content hash still gives each
	// photo an identity of its own
	const photo = (name: string) => Buffer.concat([image, Buffer.from(`sharing:${name}`)])

	let owner: BrowserSession
	let sarah: BrowserSession
	let tom: BrowserSession
	let sarahId: string
	let tomId: string

	// Photo ids, by who owns them and what they are for
	let ownerTrip1: string
	let ownerTrip2: string
	let ownerPrivate: string
	let sarahOwn: string
	let sarahPrivate: string
	let tomOwn: string
	let tomSecond: string
	let trip: string
	let sarahAlbum: string

	function trpcData<T>(body: unknown) {
		return (body as {result?: {data?: T}}).result?.data as T
	}

	async function login(credentials: {userId?: string; password: string}): Promise<BrowserSession> {
		// (Retried while the device is still coming up after a restart)
		return pRetry(
			async () => {
				const response = await got.post(`http://localhost:${umbreld.vm.httpPort}/trpc/user.login`, {
					json: credentials,
					responseType: 'json',
					retry: {limit: 0},
				})
				return {token: trpcData<string>(response.body), cookies: response.headers['set-cookie'] ?? []}
			},
			{retries: 60, factor: 1, minTimeout: 1000, maxTimeout: 1000},
		)
	}

	// Everything after this is asked as that account
	async function as(session: BrowserSession) {
		await umbreld.setBrowserSession(session.token, session.cookies)
	}

	async function media(path: string) {
		const token = await umbreld.client.user.getHttpApiToken.query()
		const url = new URL(`http://umbrel.local/${path}`)
		url.searchParams.set('token', token)
		return umbreld.browserApi.get(`${url.pathname.replace(/^\/api\//, '')}${url.search}`, {
			responseType: 'buffer',
			throwHttpErrors: false,
		})
	}

	async function upload(name: string) {
		const response = await umbreld.api.post(`photos/upload?name=${encodeURIComponent(`${name}.png`)}`, {
			body: photo(name),
			responseType: 'json',
		})
		expect(response.body).toMatchObject({status: 'imported'})
		return pRetry(
			async () => {
				const page = await umbreld.client.photos.items.list.query({filter: {query: name}, limit: 10})
				expect(page.total).toBe(1)
				return page.items[0]!.id
			},
			{retries: 240, factor: 1, minTimeout: 250, maxTimeout: 250},
		)
	}

	async function save(id: string) {
		return umbreld.api.post(`photos/save/${id}`, {responseType: 'json', throwHttpErrors: false})
	}

	// The ids in a view of the library, in no particular order
	async function library(filter: Record<string, unknown> = {}) {
		const page = await umbreld.client.photos.items.list.query({filter, limit: 100})
		expect(page.total).toBe(page.items.length)
		return page.items.map(({id}) => id).sort()
	}

	const sorted = (...ids: string[]) => [...ids].sort()

	async function albums() {
		return umbreld.client.photos.albums.list.query()
	}

	// Who an album is shared with, as its owner sees it
	async function sharedWith(albumId: string) {
		const album = (await albums()).find(({id}) => id === albumId)!
		return {everyone: album.sharedWithEveryone, accounts: [...album.sharedWith].sort()}
	}

	// Every way the bytes of an item are read
	function readsOf(id: string, ticket?: string) {
		return [
			`api/photos/original/${id}`,
			`api/photos/thumb/${id}?s=192`,
			`api/photos/thumb/${id}?s=1280`,
			...(ticket ? [`api/photos/download?ticket=${encodeURIComponent(ticket)}`] : []),
		]
	}

	beforeAll(async () => {
		image = await fse.readFile(fixturePath)
		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.signup()
		owner = await login({password: ownerPassword})
		await as(owner)
		sarahId = (await umbreld.client.user.createUser.mutate({name: 'Sarah', password: memberPassword})).userId
		tomId = (await umbreld.client.user.createUser.mutate({name: 'Tom', password: memberPassword})).userId
		sarah = await login({userId: sarahId, password: memberPassword})
		tom = await login({userId: tomId, password: memberPassword})

		// Everyone has photos of their own before anything is shared
		ownerTrip1 = await upload('owner-trip-one')
		ownerTrip2 = await upload('owner-trip-two')
		ownerPrivate = await upload('owner-private')
		await as(sarah)
		sarahOwn = await upload('sarah-own')
		sarahPrivate = await upload('sarah-private')
		await as(tom)
		tomOwn = await upload('tom-own')
		tomSecond = await upload('tom-second')
	})

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('sharing needs an account, and what an account shares is told only to the owner', async () => {
		const anyone = umbreld.unauthenticatedClient.photos
		await expect(anyone.library.sharing.query()).rejects.toThrow()
		await expect(anyone.library.share.mutate({accountId: sarahId})).rejects.toThrow()
		await expect(anyone.albums.share.mutate({id: 'album', accountId: sarahId})).rejects.toThrow()
		expect(
			(await umbreld.unauthenticatedApi.post(`photos/save/${ownerTrip1}`, {throwHttpErrors: false})).statusCode,
		).toBe(401)

		// How much an account shares is for the delete dialog in Settings, which only the owner has
		await as(sarah)
		await expect(umbreld.client.photos.library.accountSharing.query({userId: tomId})).rejects.toThrow()
		await as(owner)
		await expect(umbreld.client.photos.library.accountSharing.query({userId: tomId})).resolves.toEqual({
			albums: 0,
			libraries: 0,
		})
	})

	test('nothing is shared until someone shares it', async () => {
		await as(sarah)
		expect(await library()).toEqual(sorted(sarahOwn, sarahPrivate))
		expect(await albums()).toEqual([])
		expect((await umbreld.client.photos.sources.list.query()).map(({type}) => type)).toEqual(['umbrel'])
		expect(await umbreld.client.photos.library.sharing.query()).toEqual({sharedWith: [], sharedBy: []})
		for (const path of readsOf(ownerTrip1)) expect((await media(path)).statusCode).toBe(404)
		expect((await save(ownerTrip1)).statusCode).toBe(404)
	})

	test('an album shared with an account is in its albums and its library at once, with no accept step', async () => {
		await as(owner)
		trip = (await umbreld.client.photos.albums.create.mutate({name: 'Trip', ids: [ownerTrip1, ownerTrip2]})).id
		// Only an account there is, other than oneself, can be shared with
		await expect(umbreld.client.photos.albums.share.mutate({id: trip, accountId: 'nobody'})).rejects.toThrow()
		await expect(umbreld.client.photos.albums.share.mutate({id: trip, accountId: OWNER})).rejects.toThrow()
		await umbreld.client.photos.albums.share.mutate({id: trip, accountId: sarahId})
		expect(await albums()).toMatchObject([{id: trip, ownerId: OWNER, sharedWith: [sarahId], sharedWithEveryone: false}])
		// (Sharing what is shared already changes nothing)
		await expect(umbreld.client.photos.albums.share.mutate({id: trip, accountId: sarahId})).rejects.toThrow()

		await as(sarah)
		// The album, marked as someone else's and when it arrived
		const [album] = await albums()
		expect(album).toMatchObject({id: trip, name: 'Trip', count: 2, ownerId: OWNER, sharedWith: [sarahId]})
		expect(album!.joinedAt).toBeTypeOf('number')
		// What is in it, in the library with her own: not the rest of the owner's
		expect(await library()).toEqual(sorted(ownerTrip1, ownerTrip2, sarahOwn, sarahPrivate))
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2))
		await expect(umbreld.client.photos.items.get.query({id: ownerPrivate})).rejects.toThrow()
		// "Only mine" is the library as it was
		expect(await library({mine: true})).toEqual(sorted(sarahOwn, sarahPrivate))
		await expect(umbreld.client.photos.library.summary.query()).resolves.toMatchObject({counts: {items: 4}})
		await expect(umbreld.client.photos.library.summary.query({mine: true})).resolves.toMatchObject({counts: {items: 2}})

		// Whoever shares it is a source, named as the account and not by any path of theirs
		const sources = await umbreld.client.photos.sources.list.query()
		const source = sources.find(({type}) => type === 'account')
		expect(source).toMatchObject({accountId: OWNER, sharesLibrary: false, stats: {photos: 2}})
		expect(await library({sourceIds: [source!.id]})).toEqual(sorted(ownerTrip1, ownerTrip2))
		const item = await umbreld.client.photos.items.get.query({id: ownerTrip1})
		expect(item).toMatchObject({id: ownerTrip1, sharedBy: OWNER, source: {type: 'account', accountId: OWNER}})
		expect(item.path).toBeUndefined()
		expect(JSON.stringify(item)).not.toContain('/Home/')

		// Tom was not shared with: nothing of it is his
		await as(tom)
		expect(await library()).toEqual(sorted(tomOwn, tomSecond))
		expect(await albums()).toEqual([])
	})

	test('whoever it is shared with reads the originals, thumbnails and downloads, and nobody else does', async () => {
		await as(sarah)
		const original = await media(`api/photos/original/${ownerTrip1}`)
		expect(original.statusCode).toBe(200)
		expect(original.body).toEqual(photo('owner-trip-one'))
		for (const size of [192, 512, 1280]) {
			const thumbnail = await media(`api/photos/thumb/${ownerTrip1}?s=${size}`)
			expect(thumbnail.statusCode).toBe(200)
			expect(thumbnail.headers['content-type']).toBe('image/webp')
		}
		// One download of her own photo and one of the owner's
		const ticket = (await umbreld.client.photos.items.createDownload.mutate({ids: [ownerTrip1, sarahOwn]})).ticket
		const archive = await media(`api/photos/download?ticket=${encodeURIComponent(ticket)}`)
		expect(archive.statusCode).toBe(200)
		const files = Object.fromEntries(new AdmZip(archive.body).getEntries().map((e) => [e.entryName, e.getData()]))
		expect(files['owner-trip-one.png']).toEqual(photo('owner-trip-one'))
		expect(files['sarah-own.png']).toEqual(photo('sarah-own'))

		// Not what the owner did not put in the album
		for (const path of readsOf(ownerPrivate)) expect((await media(path)).statusCode).toBe(404)
		await expect(umbreld.client.photos.items.createDownload.mutate({ids: [ownerPrivate]})).rejects.toThrow()

		// … and nobody the album is not shared with, by its id or by a ticket of hers
		const unused = (await umbreld.client.photos.items.createDownload.mutate({ids: [ownerTrip1]})).ticket
		await as(tom)
		for (const path of readsOf(ownerTrip1, unused)) expect((await media(path)).statusCode).toBe(404)
		await expect(umbreld.client.photos.items.createDownload.mutate({ids: [ownerTrip1]})).rejects.toThrow()
	})

	test('a shared photo can be favourited and put in albums, and only its owner deletes it', async () => {
		await as(sarah)
		// A favourite is her own: the owner's stays as it was
		await umbreld.client.photos.items.setFavorite.mutate({ids: [ownerTrip1], favorite: true})
		expect(await library({favorite: true})).toEqual([ownerTrip1])
		// Deleting leaves it where it is, in her library and on the owner's disk
		await expect(umbreld.client.photos.items.delete.mutate({ids: [ownerTrip1]})).resolves.toBe(0)
		await expect(umbreld.client.photos.items.deletePermanently.mutate({ids: [ownerTrip1]})).resolves.toBe(0)
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2))
		// The album is its owner's to rename, cover, delete and share
		await expect(umbreld.client.photos.albums.rename.mutate({id: trip, name: 'Mine now'})).rejects.toThrow()
		await expect(umbreld.client.photos.albums.delete.mutate({id: trip})).rejects.toThrow()
		await expect(umbreld.client.photos.albums.share.mutate({id: trip, accountId: tomId})).rejects.toThrow()
		await expect(umbreld.client.photos.albums.setEveryone.mutate({id: trip, everyone: true})).rejects.toThrow()
		expect((await albums())[0]).toMatchObject({name: 'Trip', sharedWith: [sarahId]})

		await as(owner)
		expect(await library({favorite: true})).toEqual([])
		expect(await library()).toEqual(sorted(ownerTrip1, ownerTrip2, ownerPrivate))
		await expect(umbreld.client.photos.items.get.query({id: ownerTrip1})).resolves.toMatchObject({
			path: '/Home/Photos/owner-trip-one.png',
		})
	})

	test('everyone in an album adds to it, and takes out their own', async () => {
		// Sarah adds a photo of hers: it is the owner's to see, as hers
		await as(sarah)
		await umbreld.client.photos.albums.addItems.mutate({id: trip, ids: [sarahOwn]})
		// Her own and nothing else: the owner's photo outside the album cannot be put in by guessing its id
		await umbreld.client.photos.albums.addItems.mutate({id: trip, ids: [ownerPrivate]})
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2, sarahOwn))

		await as(owner)
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2, sarahOwn))
		const added = await umbreld.client.photos.items.get.query({id: sarahOwn})
		expect(added).toMatchObject({sharedBy: sarahId, source: {type: 'account', accountId: sarahId}})
		expect(added.path).toBeUndefined()
		expect((await media(`api/photos/original/${sarahOwn}`)).body).toEqual(photo('sarah-own'))
		// The rest of her library is not the owner's to see
		await expect(umbreld.client.photos.items.get.query({id: sarahPrivate})).rejects.toThrow()
		expect((await media(`api/photos/original/${sarahPrivate}`)).statusCode).toBe(404)

		// She takes out her own, and not the owner's
		await as(sarah)
		await expect(umbreld.client.photos.albums.removeItems.mutate({id: trip, ids: [ownerTrip2]})).resolves.toBe(0)
		await expect(umbreld.client.photos.albums.removeItems.mutate({id: trip, ids: [sarahOwn]})).resolves.toBe(1)
		await as(owner)
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2))
		await expect(umbreld.client.photos.items.get.query({id: sarahOwn})).rejects.toThrow()
		expect((await media(`api/photos/original/${sarahOwn}`)).statusCode).toBe(404)

		// The owner of the album takes out anything, whoever added it
		await as(sarah)
		await umbreld.client.photos.albums.addItems.mutate({id: trip, ids: [sarahOwn]})
		await as(owner)
		await expect(umbreld.client.photos.albums.removeItems.mutate({id: trip, ids: [sarahOwn]})).resolves.toBe(1)
		expect(await library({albumIds: [trip]})).toEqual(sorted(ownerTrip1, ownerTrip2))
	})

	test('"Save to my library" is a copy of one\'s own, which stays', async () => {
		await as(sarah)
		// Only what someone else shares is saved: not her own, and not what is not shared
		expect((await save(sarahOwn)).statusCode).toBe(404)
		expect((await save(ownerPrivate)).statusCode).toBe(404)

		const saved = await save(ownerTrip2)
		expect(saved.statusCode).toBe(200)
		expect(saved.body).toMatchObject({status: 'imported'})
		// Her own copy is the one her library shows from now on: in her files, and hers to delete
		await pRetry(
			async () => {
				const item = await umbreld.client.photos.items.get.query({id: ownerTrip2})
				expect(item.sharedBy).toBeUndefined()
				expect(item.path).toBe(`/Users/${sarahId}/Photos/owner-trip-two.png`)
			},
			{retries: 120, factor: 1, minTimeout: 250, maxTimeout: 250},
		)
		expect(await library({mine: true})).toEqual(sorted(ownerTrip2, sarahOwn, sarahPrivate))
		expect((await media(`api/photos/original/${ownerTrip2}`)).body).toEqual(photo('owner-trip-two'))
		// It is hers already, so there is nothing more to save
		expect((await save(ownerTrip2)).statusCode).toBe(404)

		// The owner's is untouched, and one file
		await as(owner)
		await expect(umbreld.client.photos.items.get.query({id: ownerTrip2})).resolves.toMatchObject({
			path: '/Home/Photos/owner-trip-two.png',
		})
	})

	test('what is shared can be shared onward, for as long as the chain back to its owner holds', async () => {
		// Sarah puts the owner's photo in an album of her own, with one of hers, and shares it with Tom
		await as(sarah)
		sarahAlbum = (await umbreld.client.photos.albums.create.mutate({name: 'For Tom', ids: [ownerTrip1, sarahOwn]})).id
		await umbreld.client.photos.albums.share.mutate({id: sarahAlbum, accountId: tomId})

		await as(tom)
		expect(await library({albumIds: [sarahAlbum]})).toEqual(sorted(ownerTrip1, sarahOwn))
		// To Tom it comes from Sarah, who shares it with him: not from the owner, whom he was never shared with
		const item = await umbreld.client.photos.items.get.query({id: ownerTrip1})
		expect(item).toMatchObject({sharedBy: sarahId, source: {accountId: sarahId}})
		expect(JSON.stringify(item)).not.toContain('/Home/')
		expect((await media(`api/photos/original/${ownerTrip1}`)).body).toEqual(photo('owner-trip-one'))
		// Being in Sarah's album does not put him in the owner's
		expect((await albums()).map(({id}) => id)).toEqual([sarahAlbum])
		await expect(umbreld.client.photos.items.get.query({id: ownerTrip2})).rejects.toThrow()

		// The owner stops sharing with Sarah: the photo is gone for Tom at once, in lists and in bytes
		await as(owner)
		await umbreld.client.photos.albums.unshare.mutate({id: trip, accountId: sarahId})
		await as(tom)
		expect(await library({albumIds: [sarahAlbum]})).toEqual([sarahOwn])
		await expect(umbreld.client.photos.items.get.query({id: ownerTrip1})).rejects.toThrow()
		for (const path of readsOf(ownerTrip1)) expect((await media(path)).statusCode).toBe(404)
		// … and for Sarah, whose album it leaves, though the album is still hers
		await as(sarah)
		expect(await library({albumIds: [sarahAlbum]})).toEqual([sarahOwn])
		expect((await albums()).map(({id}) => id)).toEqual([sarahAlbum])
		for (const path of readsOf(ownerTrip1)) expect((await media(path)).statusCode).toBe(404)
		// The copy she saved is hers, and stays
		expect(await library({mine: true})).toEqual(sorted(ownerTrip2, sarahOwn, sarahPrivate))
		expect((await media(`api/photos/original/${ownerTrip2}`)).statusCode).toBe(200)

		// Shared again, it is back in the album it was put in, for both of them
		await as(owner)
		await umbreld.client.photos.albums.share.mutate({id: trip, accountId: sarahId})
		await as(tom)
		expect(await library({albumIds: [sarahAlbum]})).toEqual(sorted(ownerTrip1, sarahOwn))
		expect((await media(`api/photos/original/${ownerTrip1}`)).statusCode).toBe(200)
	})

	test('a file changed where it is is never read as the photo that was shared', async () => {
		// The owner's file is replaced where it is, as an editor saving over it would: what
		// is at its path now is not what was put in the album. It is asked for all the
		// while, by someone it reaches through two shares.
		await as(tom)
		const before = Array.from({length: 20}, () => media(`api/photos/original/${ownerTrip1}`))
		const replaced = photo('owner-trip-one-replaced')
		const replacement = `${umbreld.vm.dataDirectory}/owner-trip-one.replacement`
		await umbreld.vm.sshAsRoot(`
			echo '${replaced.toString('base64')}' | base64 -d > '${replacement}'
			chown --reference='${umbreld.vm.dataDirectory}/home/Photos/owner-trip-one.png' '${replacement}'
			mv '${replacement}' '${umbreld.vm.dataDirectory}/home/Photos/owner-trip-one.png'
		`)
		const after = Array.from({length: 20}, () => media(`api/photos/original/${ownerTrip1}`))
		for (const response of await Promise.all([...before, ...after])) {
			// Whenever it was asked for, it was the shared photo or nothing
			if (response.statusCode === 200) expect(response.body).toEqual(photo('owner-trip-one'))
			expect(response.body.equals(replaced)).toBe(false)
		}
		// Once the change is indexed the photo that was shared is gone, and the new one was never shared
		await as(owner)
		const replacedId = await pRetry(
			async () => {
				const page = await umbreld.client.photos.items.list.query({filter: {query: 'owner-trip-one'}, limit: 10})
				expect(page.total).toBe(1)
				expect(page.items[0]!.id).not.toBe(ownerTrip1)
				return page.items[0]!.id
			},
			{retries: 240, factor: 1, minTimeout: 250, maxTimeout: 250},
		)
		for (const session of [sarah, tom]) {
			await as(session)
			await expect(umbreld.client.photos.items.get.query({id: ownerTrip1})).rejects.toThrow()
			await expect(umbreld.client.photos.items.get.query({id: replacedId})).rejects.toThrow()
			expect((await media(`api/photos/original/${ownerTrip1}`)).statusCode).toBe(404)
			expect((await media(`api/photos/original/${replacedId}`)).statusCode).toBe(404)
		}
	})

	test('a whole library is shared with one account at a time, and never what is deleted', async () => {
		await as(tom)
		await umbreld.client.photos.library.share.mutate({accountId: OWNER})
		await expect(umbreld.client.photos.library.sharing.query()).resolves.toEqual({sharedWith: [OWNER], sharedBy: []})

		await as(owner)
		await expect(umbreld.client.photos.library.sharing.query()).resolves.toEqual({sharedWith: [], sharedBy: [tomId]})
		expect(await library({mine: true})).toHaveLength(3)
		const tomSource = (await umbreld.client.photos.sources.list.query()).find(({accountId}) => accountId === tomId)
		expect(tomSource).toMatchObject({type: 'account', sharesLibrary: true})
		// Tom's own photos, and not what others share with Tom: Sarah's album stays between the two of them
		expect(await library({sourceIds: [tomSource!.id]})).toEqual(sorted(tomOwn, tomSecond))
		await expect(umbreld.client.photos.items.get.query({id: sarahOwn})).rejects.toThrow()
		expect((await media(`api/photos/original/${tomOwn}`)).body).toEqual(photo('tom-own'))

		// What Tom adds arrives, and what he deletes leaves, without anything being shared again
		await as(tom)
		const tomNew = await upload('tom-new')
		await umbreld.client.photos.items.delete.mutate({ids: [tomSecond]})
		await as(owner)
		await pRetry(async () => expect(await library({sourceIds: [tomSource!.id]})).toEqual(sorted(tomOwn, tomNew)), {
			retries: 120,
			factor: 1,
			minTimeout: 250,
			maxTimeout: 250,
		})
		await expect(umbreld.client.photos.items.get.query({id: tomSecond, deleted: true})).rejects.toThrow()
		expect((await media(`api/photos/original/${tomSecond}`)).statusCode).toBe(404)
		expect(await library({deleted: true})).toEqual([])

		// Leaving is the receiver's: gone from the library, and from who Tom shares with
		await umbreld.client.photos.library.leave.mutate({ownerId: tomId})
		expect(await library()).toHaveLength(3)
		expect((await media(`api/photos/original/${tomOwn}`)).statusCode).toBe(404)
		await as(tom)
		await expect(umbreld.client.photos.library.sharing.query()).resolves.toEqual({sharedWith: [], sharedBy: []})
		// … and stopping is the sharer's
		await umbreld.client.photos.library.share.mutate({accountId: sarahId})
		await as(sarah)
		expect((await media(`api/photos/original/${tomOwn}`)).statusCode).toBe(200)
		await as(tom)
		await umbreld.client.photos.library.unshare.mutate({accountId: sarahId})
		await as(sarah)
		expect((await media(`api/photos/original/${tomOwn}`)).statusCode).toBe(404)
	})

	test('an album shared with everyone takes in accounts made later, and leaving it lasts', async () => {
		await as(owner)
		await umbreld.client.photos.albums.setEveryone.mutate({id: trip, everyone: true})
		expect(await sharedWith(trip)).toEqual({everyone: true, accounts: sorted(sarahId, tomId)})
		await as(tom)
		expect((await albums()).map(({id}) => id)).toContain(trip)

		// An account made now is in it from its first look
		await as(owner)
		const ninaId = (await umbreld.client.user.createUser.mutate({name: 'Nina', password: memberPassword})).userId
		const nina = await login({userId: ninaId, password: memberPassword})
		await as(nina)
		expect((await albums()).map(({id}) => id)).toEqual([trip])
		expect(await library()).toEqual([ownerTrip2])
		expect((await media(`api/photos/original/${ownerTrip2}`)).body).toEqual(photo('owner-trip-two'))

		// Leaving takes her out, and "everyone" does not put her back
		await umbreld.client.photos.albums.leave.mutate({id: trip})
		expect(await albums()).toEqual([])
		expect(await library()).toEqual([])
		expect((await media(`api/photos/original/${ownerTrip2}`)).statusCode).toBe(404)
		// (An album's owner does not leave it)
		await as(owner)
		await expect(umbreld.client.photos.albums.leave.mutate({id: trip})).rejects.toThrow()
		// Turned off, everyone still in it stays: it only stops taking in new accounts
		await umbreld.client.photos.albums.setEveryone.mutate({id: trip, everyone: false})
		expect(await sharedWith(trip)).toEqual({everyone: false, accounts: sorted(sarahId, tomId)})
		// … and she is back only when she is shared with again
		await umbreld.client.photos.albums.share.mutate({id: trip, accountId: ninaId})
		await as(nina)
		expect((await albums()).map(({id}) => id)).toEqual([trip])
	})

	test('sharing survives a restart', async () => {
		await umbreld.vm.powerOff()
		await umbreld.vm.powerOn()
		owner = await login({password: ownerPassword})
		sarah = await login({userId: sarahId, password: memberPassword})
		tom = await login({userId: tomId, password: memberPassword})

		await as(tom)
		await pRetry(
			async () => {
				expect((await albums()).map(({id}) => id).sort()).toEqual(sorted(sarahAlbum, trip))
				expect(await library({albumIds: [sarahAlbum]})).toEqual([sarahOwn])
				expect((await media(`api/photos/original/${sarahOwn}`)).body).toEqual(photo('sarah-own'))
				expect((await media(`api/photos/original/${ownerTrip2}`)).body).toEqual(photo('owner-trip-two'))
			},
			{retries: 240, factor: 1, minTimeout: 500, maxTimeout: 500},
		)
		// … and so does what was not shared
		expect((await media(`api/photos/original/${sarahPrivate}`)).statusCode).toBe(404)
		expect((await media(`api/photos/original/${ownerPrivate}`)).statusCode).toBe(404)
	})

	test('deleting an account takes what it shared, and its place in what others share', async () => {
		// Before it goes, the owner is told how much it shares
		await as(owner)
		await expect(umbreld.client.photos.library.accountSharing.query({userId: sarahId})).resolves.toEqual({
			albums: 1,
			libraries: 0,
		})
		await umbreld.client.user.deleteUser.mutate({userId: sarahId})

		// Her album and her photo in it are gone for Tom
		await as(tom)
		expect((await albums()).map(({id}) => id)).toEqual([trip])
		await expect(umbreld.client.photos.items.get.query({id: sarahOwn})).rejects.toThrow()
		expect((await media(`api/photos/original/${sarahOwn}`)).statusCode).toBe(404)
		expect((await umbreld.client.photos.sources.list.query()).map(({accountId}) => accountId)).not.toContain(sarahId)

		// … and the owner's album no longer counts her among who it is shared with
		await as(owner)
		expect((await albums()).find(({id}) => id === trip)!.sharedWith).not.toContain(sarahId)
		// An account made with her name is a new account, with none of what was shared with her
		const again = (await umbreld.client.user.createUser.mutate({name: 'Sarah', password: memberPassword})).userId
		const newcomer = await login({userId: again, password: memberPassword})
		await as(newcomer)
		expect(await albums()).toEqual([])
		expect(await library()).toEqual([])
		expect((await media(`api/photos/original/${ownerTrip2}`)).statusCode).toBe(404)
	})
})
