import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

const guestHome = '/home/umbrel/umbrel/home'
const guestTrash = '/home/umbrel/umbrel/trash'
const guestTrashMeta = '/home/umbrel/umbrel/trash-meta'

describe('Trash, restore and delete', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false

	const root = (script: string) => umbreld.vm.sshAsRoot(script)
	const list = async (guestPath: string) => (await root(`ls -A '${guestPath}'`)).split('\n').filter(Boolean).sort()
	const read = (guestPath: string) => root(`cat '${guestPath}'`)
	const upload = (path: string, content: string) =>
		umbreld.api.post(`files/upload?path=${encodeURIComponent(path)}&collision=replace`, {body: content})
	const names = async (path: string) =>
		(await umbreld.client.files.list.query({path})).files.map((file) => file.name).sort()

	beforeAll(async () => {
		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.registerAndLogin()
	})

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('trashing a file moves it to the trash and records where it came from', async () => {
		await umbreld.client.files.createDirectory.mutate({path: '/Home/trash-test'})
		await upload('/Home/trash-test/file.txt', 'first')

		await expect(umbreld.client.files.trash.mutate({path: '/Home/trash-test/file.txt'})).resolves.toBe(
			'/Trash/file.txt',
		)
		expect(await names('/Home/trash-test')).toEqual([])
		expect(await names('/Trash')).toEqual(['file.txt'])
		expect(await read(`${guestTrash}/file.txt`)).toBe('first')
		expect(JSON.parse(await read(`${guestTrashMeta}/file.txt.json`))).toEqual({path: '/Home/trash-test/file.txt'})

		// What is in the trash can be restored or deleted, and nothing else
		const [trashed] = (await umbreld.client.files.list.query({path: '/Trash'})).files
		expect(trashed.operations).toEqual(expect.arrayContaining(['restore', 'delete']))
		expect(trashed.operations).not.toContain('trash')
	})

	test('trashing another of the same name keeps both', async () => {
		await upload('/Home/trash-test/file.txt', 'second')
		await expect(umbreld.client.files.trash.mutate({path: '/Home/trash-test/file.txt'})).resolves.toBe(
			'/Trash/file (2).txt',
		)
		expect(await names('/Trash')).toEqual(['file (2).txt', 'file.txt'])
		expect(await read(`${guestTrash}/file (2).txt`)).toBe('second')
	})

	test('trashing what is not there fails and leaves the trash as it was', async () => {
		await expect(umbreld.client.files.trash.mutate({path: '/Home/trash-test/missing.txt'})).rejects.toThrow(
			'[source-not-exists]',
		)
		await expect(umbreld.client.files.trash.mutate({path: '/Home/Downloads'})).rejects.toThrow(
			'[operation-not-allowed]',
		)
		expect(await names('/Trash')).toEqual(['file (2).txt', 'file.txt'])
	})

	test('restoring puts a file back where it was', async () => {
		await expect(umbreld.client.files.restore.mutate({path: '/Trash/file.txt'})).resolves.toBe(
			'/Home/trash-test/file.txt',
		)
		expect(await read(`${guestHome}/trash-test/file.txt`)).toBe('first')
		expect(await names('/Trash')).toEqual(['file (2).txt'])
		expect(await list(guestTrashMeta)).toEqual(['file (2).txt.json'])
		// It belongs to the user's files as it did before
		expect(await root(`stat --format '%U:%G' '${guestHome}/trash-test/file.txt'`)).toBe('umbrel:umbrel')
	})

	test('restoring onto a file that is there now fails, keeps both or replaces it, as asked', async () => {
		const restore = (collision: 'error' | 'keep-both' | 'replace') =>
			umbreld.client.files.restore.mutate({path: '/Trash/file (2).txt', collision})

		await expect(restore('error')).rejects.toThrow('[destination-already-exists]')
		expect(await read(`${guestHome}/trash-test/file.txt`)).toBe('first')
		expect(await names('/Trash')).toEqual(['file (2).txt'])

		await expect(restore('keep-both')).resolves.toBe('/Home/trash-test/file (2).txt')
		expect(await read(`${guestHome}/trash-test/file (2).txt`)).toBe('second')
		expect(await read(`${guestHome}/trash-test/file.txt`)).toBe('first')

		// Trash it again and replace the one that is there
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/file (2).txt'})
		await expect(
			umbreld.client.files.restore.mutate({path: '/Trash/file (2).txt', collision: 'replace'}),
		).resolves.toBe('/Home/trash-test/file (2).txt')
		expect(await names('/Home/trash-test')).toEqual(['file (2).txt', 'file.txt'])
		expect(await names('/Trash')).toEqual([])
	})

	test('restoring a folder over one that is there replaces all of it', async () => {
		await root(`
			mkdir -p '${guestHome}/trash-test/folder/old'
			echo old > '${guestHome}/trash-test/folder/old/file.txt'
			chown -R umbrel:umbrel '${guestHome}/trash-test/folder'
		`)
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/folder'})
		await root(`
			mkdir -p '${guestHome}/trash-test/folder/new'
			echo new > '${guestHome}/trash-test/folder/new/file.txt'
			chown -R umbrel:umbrel '${guestHome}/trash-test/folder'
		`)
		await umbreld.client.files.restore.mutate({path: '/Trash/folder', collision: 'replace'})
		expect(await list(`${guestHome}/trash-test/folder`)).toEqual(['old'])
		expect(await read(`${guestHome}/trash-test/folder/old/file.txt`)).toBe('old')
	})

	test('restoring never replaces a folder with a file, or a file with a folder', async () => {
		// A file is trashed, and a folder with something in it takes its name
		await upload('/Home/trash-test/kind', 'was a file')
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/kind'})
		await root(`
			mkdir -p '${guestHome}/trash-test/kind'
			echo keep > '${guestHome}/trash-test/kind/keep.txt'
			chown -R umbrel:umbrel '${guestHome}/trash-test/kind'
		`)
		await expect(umbreld.client.files.restore.mutate({path: '/Trash/kind', collision: 'replace'})).rejects.toThrow(
			'[move-failed]',
		)
		expect(await read(`${guestHome}/trash-test/kind/keep.txt`)).toBe('keep')
		expect(await read(`${guestTrash}/kind`)).toBe('was a file')

		// And the other way round
		await umbreld.client.files.delete.mutate({path: '/Trash/kind'})
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/kind'})
		await upload('/Home/trash-test/kind', 'now a file')
		await expect(umbreld.client.files.restore.mutate({path: '/Trash/kind', collision: 'replace'})).rejects.toThrow(
			'[move-failed]',
		)
		expect(await read(`${guestHome}/trash-test/kind`)).toBe('now a file')
		expect(await read(`${guestTrash}/kind/keep.txt`)).toBe('keep')

		await umbreld.client.files.delete.mutate({path: '/Trash/kind'})
		await root(`rm '${guestHome}/trash-test/kind' '${guestTrashMeta}/kind.json'`)
	})

	test('restoring makes the folder a file was in again when that is gone', async () => {
		await umbreld.client.files.createDirectory.mutate({path: '/Home/trash-test/gone'})
		await umbreld.client.files.createDirectory.mutate({path: '/Home/trash-test/gone/deeper'})
		await upload('/Home/trash-test/gone/deeper/file.txt', 'deep')
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/gone/deeper/file.txt'})
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/gone'})
		await umbreld.client.files.delete.mutate({path: '/Trash/gone'})

		await expect(umbreld.client.files.restore.mutate({path: '/Trash/file.txt'})).resolves.toBe(
			'/Home/trash-test/gone/deeper/file.txt',
		)
		expect(await read(`${guestHome}/trash-test/gone/deeper/file.txt`)).toBe('deep')
	})

	test('a file inside a trashed folder is restored to where it was inside it', async () => {
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/gone'})
		await expect(umbreld.client.files.restore.mutate({path: '/Trash/gone/deeper/file.txt'})).resolves.toBe(
			'/Home/trash-test/gone/deeper/file.txt',
		)
		expect(await read(`${guestHome}/trash-test/gone/deeper/file.txt`)).toBe('deep')
		// The folder is still in the trash, and so is its record
		expect(await names('/Trash')).toEqual(['gone'])
		expect(await list(guestTrashMeta)).toEqual(['gone.json'])
	})

	test('deleting removes a folder and everything in it for good', async () => {
		await root(`
			mkdir -p '${guestTrash}/gone/deeper/a/b/c'
			for i in $(seq 1 200); do echo $i > '${guestTrash}/gone/deeper/a/b/c/file-'$i; done
			mkdir -m 000 '${guestTrash}/gone/deeper/unreadable'
			touch "${guestTrash}/gone/deeper/$(printf 'not-text-\\xe9')"
		`)
		// Asked for twice at once, as a second click does, both find it deleted
		const twice = Promise.all([
			umbreld.client.files.delete.mutate({path: '/Trash/gone'}),
			umbreld.client.files.delete.mutate({path: '/Trash/gone'}),
		])
		await expect(twice).resolves.toEqual([true, true])
		expect(await names('/Trash')).toEqual([])
		expect(await list(guestTrash)).toEqual([])

		// What is already gone counts as deleted
		await expect(umbreld.client.files.delete.mutate({path: '/Trash/gone'})).resolves.toBe(true)
		await expect(umbreld.client.files.delete.mutate({path: '/Trash/missing/deeper/file.txt'})).resolves.toBe(true)

		// Only what is in the trash can be deleted for good
		await expect(umbreld.client.files.delete.mutate({path: '/Home/trash-test/file.txt'})).rejects.toThrow(
			'[operation-not-allowed]',
		)
		expect(await read(`${guestHome}/trash-test/file.txt`)).toBe('first')
	})

	test('deleting several at once reports each', async () => {
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/file.txt'})
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/file (2).txt'})
		await expect(
			umbreld.client.files.deleteMany.mutate({paths: ['/Trash/file.txt', '/Trash/file (2).txt', '/Trash/file.txt']}),
		).resolves.toEqual([true, true, true])
		expect(await names('/Trash')).toEqual([])
	})

	test('emptying the trash removes everything in it and every record', async () => {
		await upload('/Home/trash-test/one.txt', 'one')
		await upload('/Home/trash-test/two.txt', 'two')
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/one.txt'})
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/two.txt'})
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/folder'})
		expect(await names('/Trash')).toEqual(['folder', 'one.txt', 'two.txt'])

		// What was never trashed through Files goes too, whatever it is
		await root(`
			mkdir -p '${guestTrash}/stray/deep'
			for i in $(seq 1 200); do echo $i > '${guestTrash}/stray/deep/file-'$i; done
			touch '${guestTrash}/.hidden' "${guestTrash}/$(printf 'not-text-\\xe9')"
			ln -s '${guestHome}/trash-test' '${guestTrash}/link-to-home'
		`)

		// Asked for twice at once, both find it empty
		const twice = Promise.all([umbreld.client.files.emptyTrash.mutate(), umbreld.client.files.emptyTrash.mutate()])
		await expect(twice).resolves.toEqual([true, true])
		expect(await list(guestTrash)).toEqual([])
		expect(await list(guestTrashMeta)).toEqual([])
		// Nothing outside the trash went with it
		expect(await names('/Home/trash-test')).toEqual(['gone'])
	})

	test("a member's trash is their own", async () => {
		const member = await umbreld.client.user.createUser.mutate({name: 'Member', password: 'member-password'})
		await upload('/Home/trash-test/owner.txt', 'owner')
		await umbreld.client.files.trash.mutate({path: '/Home/trash-test/owner.txt'})

		umbreld.setAuthToken(await umbreld.client.user.login.mutate({userId: member.userId, password: 'member-password'}))
		const home = `/Users/${member.userId}`
		await upload(`${home}/Documents/member.txt`, 'member')
		await expect(umbreld.client.files.trash.mutate({path: `${home}/Documents/member.txt`})).resolves.toBe(
			`${home}/Trash/member.txt`,
		)
		expect(await names(`${home}/Trash`)).toEqual(['member.txt'])

		// They cannot see, restore or delete what the owner trashed
		await expect(umbreld.client.files.list.query({path: '/Trash'})).rejects.toThrow()
		await expect(umbreld.client.files.restore.mutate({path: '/Trash/owner.txt'})).rejects.toThrow()
		await expect(umbreld.client.files.delete.mutate({path: '/Trash/owner.txt'})).rejects.toThrow()

		// Emptying theirs leaves the owner's
		await expect(umbreld.client.files.emptyTrash.mutate()).resolves.toBe(true)
		expect(await names(`${home}/Trash`)).toEqual([])
		expect(await list(guestTrash)).toEqual(['owner.txt'])

		await expect(umbreld.client.files.restore.mutate({path: `${home}/Trash/member.txt`})).rejects.toThrow(
			'[source-not-exists]',
		)

		// A trash folder that is gone is made again by the next thing trashed
		await root(`rmdir '/home/umbrel/umbrel/members/${member.userId}/trash'`)
		await upload(`${home}/Documents/again.txt`, 'again')
		await expect(umbreld.client.files.trash.mutate({path: `${home}/Documents/again.txt`})).resolves.toBe(
			`${home}/Trash/again.txt`,
		)
		expect(await names(`${home}/Trash`)).toEqual(['again.txt'])
	})
})
