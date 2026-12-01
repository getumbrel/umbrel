import {once} from 'node:events'

import AdmZip from 'adm-zip'
import pWaitFor from 'p-wait-for'
import {expect, beforeAll, afterAll, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

// Files reads and writes through directories it holds open. These tests put
// a link where a folder was while a request is under way, which is what an
// app, an SMB client or another account with access to the folder could do,
// and check that nothing is read from or written to where the link leads.

const guestHome = '/home/umbrel/umbrel/home'
// Beside Home and not in it: nothing a Files request may reach
const outside = '/home/umbrel/umbrel/held-paths-outside'

describe('Files paths while folders are swapped for links', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>

	const root = (script: string) => umbreld.vm.sshAsRoot(script)
	const list = async (guestPath: string) => (await root(`ls -A '${guestPath}'`)).split('\n').filter(Boolean).sort()
	const upload = (path: string, content: string | Buffer) =>
		umbreld.api.post(`files/upload?path=${encodeURIComponent(path)}`, {body: content})
	const failure = async (request: Promise<unknown>) => {
		const error = await request.then(
			() => undefined,
			(error) => error,
		)
		return error?.response?.statusCode ?? error?.message
	}

	beforeAll(async () => {
		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.registerAndLogin()
		await root(`mkdir -p '${outside}' && echo secret > '${outside}/secret.txt'`)
	})

	afterAll(async () => await umbreld?.cleanup())

	// Starts an upload into a folder, and runs `swap` once its first half is
	// being written. Returns the response to the finished upload.
	const uploadWhile = async (folder: string, swap: () => Promise<unknown>) => {
		await umbreld.client.files.createDirectory.mutate({path: `/Home/${folder}`})
		const uploadStream = umbreld.api.stream.post(`files/upload?path=/Home/${folder}/file.txt`, {
			throwHttpErrors: false,
		})
		try {
			uploadStream.write(Buffer.from('first half, '))
			await pWaitFor(async () => (await list(`${guestHome}/${folder}`)).length === 1, {
				interval: 500,
				timeout: 60_000,
			})
			await swap()
			uploadStream.end(Buffer.from('second half'))
			const [response] = await once(uploadStream, 'response')
			return response.statusCode as number
		} finally {
			if (!uploadStream.destroyed) uploadStream.destroy()
		}
	}

	test('an upload ends up in the folder it was sent to when that folder is renamed while it arrives', async () => {
		const status = await uploadWhile('upload-renamed', () =>
			root(`mv '${guestHome}/upload-renamed' '${guestHome}/upload-renamed-moved'`),
		)
		expect(status).toBe(200)

		// It is in the folder that was opened for it, with nothing left over,
		// and no folder was made again at the old name
		expect(await list(`${guestHome}/upload-renamed-moved`)).toEqual(['file.txt'])
		expect(await root(`cat '${guestHome}/upload-renamed-moved/file.txt'`)).toBe('first half, second half')
		expect(await list(guestHome)).not.toContain('upload-renamed')
	})

	test('an upload is refused when a link out of Home is put at its folder while it arrives', async () => {
		const status = await uploadWhile('upload-swap', async () => {
			await root(`mv '${guestHome}/upload-swap' '${guestHome}/upload-swap-moved'`)
			await root(`ln -s '${outside}' '${guestHome}/upload-swap'`)
		})
		expect(status).toBeGreaterThanOrEqual(400)

		// Nothing was written where the link leads, and what had been written
		// of the upload was cleaned up in the folder it was being written to
		expect(await list(outside)).toEqual(['secret.txt'])
		expect(await list(`${guestHome}/upload-swap-moved`)).toEqual([])
	})

	test('a zip download never takes in what a link put in the folder leads to', async () => {
		// A file large enough that the download stalls on it until it is read,
		// and after it a folder that is still to be gone through
		await root(`
			mkdir -p '${guestHome}/zip-swap/tree/inner'
			head -c 134217728 /dev/urandom > '${guestHome}/zip-swap/big.bin'
			echo inside > '${guestHome}/zip-swap/tree/inner/inside.txt'
			chown -R umbrel:umbrel '${guestHome}/zip-swap'
		`)
		const download = umbreld.api.stream('files/download?path=/Home/zip-swap/big.bin&path=/Home/zip-swap/tree')
		const chunks: Buffer[] = []
		try {
			// The archive has started and is waiting to be read
			const [response] = await once(download, 'response')
			expect(response.statusCode).toBe(200)
			await new Promise((resolve) => setTimeout(resolve, 3000))

			// The folder it has not reached yet becomes a link out of Home
			await root(`mv '${guestHome}/zip-swap/tree/inner' '${guestHome}/zip-swap/tree/inner-moved'`)
			await root(`ln -s '${outside}' '${guestHome}/zip-swap/tree/inner'`)

			// The rest of the archive is read
			for await (const chunk of download) chunks.push(chunk as Buffer)
		} finally {
			if (!download.destroyed) download.destroy()
		}

		const entries = new AdmZip(Buffer.concat(chunks)).getEntries()
		const names = entries.map((entry) => entry.entryName).sort()
		// The link is in the archive as a link. What it leads to is not.
		expect(names).toContain('big.bin')
		expect(names).toContain('tree/inner-moved/inside.txt')
		expect(names.some((name) => name.includes('secret'))).toBe(false)
		for (const entry of entries) {
			if (entry.entryName !== 'big.bin') expect(entry.getData().toString()).not.toContain('secret')
		}
	})

	test('a zip download leaves out what is gone by the time it is reached', async () => {
		await root(
			`echo later > '${guestHome}/zip-swap/later.txt' && chown umbrel:umbrel '${guestHome}/zip-swap/later.txt'`,
		)
		const download = umbreld.api.stream('files/download?path=/Home/zip-swap/big.bin&path=/Home/zip-swap/later.txt')
		const chunks: Buffer[] = []
		try {
			// The archive stalls on the large file, and what comes after it goes
			const [response] = await once(download, 'response')
			expect(response.statusCode).toBe(200)
			await new Promise((resolve) => setTimeout(resolve, 3000))
			await root(`rm '${guestHome}/zip-swap/later.txt'`)
			for await (const chunk of download) chunks.push(chunk as Buffer)
		} finally {
			if (!download.destroyed) download.destroy()
		}
		const names = new AdmZip(Buffer.concat(chunks)).getEntries().map((entry) => entry.entryName)
		expect(names).toEqual(['big.bin'])
	})

	test('a link to somewhere in Home is followed by every operation', async () => {
		await root(`
			mkdir -p '${guestHome}/links/real/folder'
			echo linked > '${guestHome}/links/real/file.txt'
			ln -s real '${guestHome}/links/inside'
			ln -s real/file.txt '${guestHome}/links/file-link.txt'
			chown -R --no-dereference umbrel:umbrel '${guestHome}/links'
		`)

		// Reads
		const listing = await umbreld.client.files.list.query({path: '/Home/links/inside'})
		expect(listing.files.map((file) => file.name).sort()).toEqual(['file.txt', 'folder'])
		const viewed = await umbreld.api.get('files/view?path=/Home/links/inside/file.txt', {responseType: 'text'})
		expect(viewed.body).toBe('linked\n')
		const viewedLink = await umbreld.api.get('files/view?path=/Home/links/file-link.txt', {responseType: 'text'})
		expect(viewedLink.body).toBe('linked\n')
		const downloaded = await umbreld.api.get('files/download?path=/Home/links/file-link.txt', {responseType: 'text'})
		expect(downloaded.body).toBe('linked\n')
		const zipped = await umbreld.api.get('files/download?path=/Home/links/inside', {responseType: 'buffer'})
		expect(
			new AdmZip(zipped.body)
				.getEntries()
				.map((entry) => entry.entryName)
				.sort(),
		).toEqual(['inside/file.txt', 'inside/folder/'])

		// A link to a folder is copied as the folder it leads to, into the folder
		// the link itself is in as anywhere else, and so is a file reached through it
		await expect(
			umbreld.client.files.copy.mutate({path: '/Home/links/inside', toDirectory: '/Home/links'}),
		).resolves.toBe('/Home/links/inside (2)')
		await umbreld.client.files.copy.mutate({path: '/Home/links/inside/file.txt', toDirectory: '/Home/links'})
		expect(await list(`${guestHome}/links`)).toEqual(['file-link.txt', 'file.txt', 'inside', 'inside (2)', 'real'])
		expect(await list(`${guestHome}/links/inside (2)`)).toEqual(['file.txt', 'folder'])
		expect(await root(`cat '${guestHome}/links/file.txt' '${guestHome}/links/inside (2)/file.txt'`)).toBe(
			'linked\nlinked',
		)
		expect(await root(`stat -c '%U %F' '${guestHome}/links/inside (2)' '${guestHome}/links/inside'`)).toBe(
			'umbrel directory\numbrel symbolic link',
		)

		// Writes
		await umbreld.client.files.createDirectory.mutate({path: '/Home/links/inside/made'})
		await upload('/Home/links/inside/uploaded.txt', 'uploaded')
		await umbreld.client.files.rename.mutate({path: '/Home/links/inside/uploaded.txt', newName: 'renamed.txt'})
		await umbreld.client.files.copy.mutate({
			path: '/Home/links/inside/file.txt',
			toDirectory: '/Home/links/inside/made',
		})
		await umbreld.client.files.move.mutate({path: '/Home/links/inside/folder', toDirectory: '/Home/links/inside/made'})
		await umbreld.client.files.trash.mutate({path: '/Home/links/inside/renamed.txt'})
		expect(await list(`${guestHome}/links/real`)).toEqual(['file.txt', 'made'])
		expect(await list(`${guestHome}/links/real/made`)).toEqual(['file.txt', 'folder'])
		expect(await root(`cat '${guestHome}/links/real/made/file.txt'`)).toBe('linked')
		expect((await umbreld.client.files.list.query({path: '/Trash'})).files.map((file) => file.name)).toContain(
			'renamed.txt',
		)
	})

	test('a link that leads out of Home is refused by every operation', async () => {
		await root(`
			mkdir -p '${guestHome}/escape'
			ln -s '${outside}' '${guestHome}/escape/out'
			ln -s '${outside}/secret.txt' '${guestHome}/escape/secret-link.txt'
			echo mine > '${guestHome}/escape/mine.txt'
			chown -R --no-dereference umbrel:umbrel '${guestHome}/escape'
		`)
		const files = umbreld.client.files

		// Reads
		await expect(files.list.query({path: '/Home/escape/out'})).rejects.toThrow()
		expect(await failure(umbreld.api.get('files/view?path=/Home/escape/out/secret.txt'))).toBe(404)
		expect(await failure(umbreld.api.get('files/view?path=/Home/escape/secret-link.txt'))).toBe(404)
		expect(await failure(umbreld.api.get('files/download?path=/Home/escape/out/secret.txt'))).toBe(404)
		expect(await failure(umbreld.api.get('files/download?path=/Home/escape/secret-link.txt'))).toBe(404)
		expect(await failure(umbreld.api.get('files/download?path=/Home/escape/out'))).toBe(404)

		// Writes
		await expect(files.createDirectory.mutate({path: '/Home/escape/out/made'})).rejects.toThrow()
		expect(await failure(upload('/Home/escape/out/uploaded.txt', 'uploaded'))).toBe(400)
		await expect(files.rename.mutate({path: '/Home/escape/out/secret.txt', newName: 'renamed.txt'})).rejects.toThrow()
		await expect(files.copy.mutate({path: '/Home/escape/mine.txt', toDirectory: '/Home/escape/out'})).rejects.toThrow()
		await expect(
			files.copy.mutate({path: '/Home/escape/out/secret.txt', toDirectory: '/Home/escape'}),
		).rejects.toThrow()
		await expect(files.move.mutate({path: '/Home/escape/mine.txt', toDirectory: '/Home/escape/out'})).rejects.toThrow()
		await expect(files.trash.mutate({path: '/Home/escape/out/secret.txt'})).rejects.toThrow()
		await expect(files.archive.mutate({paths: ['/Home/escape/out/secret.txt']})).rejects.toThrow()

		// A link whose target is bytes and no text is refused the same, where
		// it leads out through a folder of that name
		await root(`
			mkdir "${guestHome}/escape/$(printf '\\xff')"
			ln -s "$(printf '\\xff')/../../../$(basename '${outside}')" '${guestHome}/escape/bytes'
			chown -R --no-dereference umbrel:umbrel '${guestHome}/escape'
		`)
		expect(await root(`cat '${guestHome}/escape/bytes/secret.txt'`)).toBe('secret')
		await expect(files.list.query({path: '/Home/escape/bytes'})).rejects.toThrow()
		expect(await failure(umbreld.api.get('files/view?path=/Home/escape/bytes/secret.txt'))).toBe(404)
		await expect(files.rename.mutate({path: '/Home/escape/bytes', newName: 'renamed'})).rejects.toThrow()

		// A link that goes up from where another link leads is followed as the
		// kernel follows it: from the folder that link leads to, and not from
		// the one it is in
		await root(`ln -s out/.. '${guestHome}/escape/up' && chown --no-dereference umbrel:umbrel '${guestHome}/escape/up'`)
		expect(await root(`ls '${guestHome}/escape/up/' | grep -c '^home$'`)).toBe('1')
		await expect(files.list.query({path: '/Home/escape/up'})).rejects.toThrow()
		await expect(files.list.query({path: '/Home/escape/up/home'})).rejects.toThrow()
		expect(await failure(umbreld.api.get('files/view?path=/Home/escape/up/mine.txt'))).toBe(404)
		expect(await failure(upload('/Home/escape/up/uploaded.txt', 'uploaded'))).toBe(400)

		// A chain of links as long as the kernel will follow still leads out by
		// its name, and is refused: 39 links from chain-39, 40 from chain-40
		await root(`
			cd '${guestHome}/escape'
			ln -s '${outside}' chain-1
			for i in $(seq 2 40); do ln -s chain-$((i - 1)) chain-$i; done
			chown --no-dereference umbrel:umbrel chain-*
		`)
		for (const chain of ['chain-38', 'chain-39', 'chain-40']) {
			expect(await root(`cat '${guestHome}/escape/${chain}/secret.txt'`), chain).toBe('secret')
			await expect(files.list.query({path: `/Home/escape/${chain}`}), chain).rejects.toThrow()
			await expect(files.rename.mutate({path: `/Home/escape/${chain}`, newName: 'renamed'}), chain).rejects.toThrow()
			expect(await failure(umbreld.api.get(`files/view?path=/Home/escape/${chain}/secret.txt`)), chain).toBe(404)
		}

		// A link that leads out to nothing, as an app's link to a path in its
		// own container does, is an entry like any other: it goes with the rest
		await root(
			`mkdir '${guestHome}/escape-gone' && ln -s /nowhere/on/this/device '${guestHome}/escape-gone/gone' && echo x > '${guestHome}/escape-gone/file.txt' && chown -R --no-dereference umbrel:umbrel '${guestHome}/escape-gone'`,
		)
		await expect(files.rename.mutate({path: '/Home/escape-gone/gone', newName: 'gone-renamed'})).resolves.toBe(
			'/Home/escape-gone/gone-renamed',
		)
		// There is nothing below it, and its name is taken: an upload told to
		// keep both goes beside it, and the next upload is not left waiting
		await expect(files.createDirectory.mutate({path: '/Home/escape-gone/gone-renamed/below'})).rejects.toThrow()
		const taken = encodeURIComponent('/Home/escape-gone/gone-renamed')
		await umbreld.api.post(`files/upload?path=${taken}&collision=keep-both`, {body: 'beside'})
		await upload('/Home/escape-gone/after.txt', 'after')
		expect(await list(`${guestHome}/escape-gone`)).toEqual([
			'after.txt',
			'file.txt',
			'gone-renamed',
			'gone-renamed (2)',
		])
		expect(await root(`readlink '${guestHome}/escape-gone/gone-renamed'`)).toBe('/nowhere/on/this/device')
		for (const name of ['gone-renamed', 'gone-renamed (2)', 'after.txt', 'file.txt']) {
			await files.trash.mutate({path: `/Home/escape-gone/${name}`})
		}
		expect(await list(`${guestHome}/escape-gone`)).toEqual([])

		// Nothing out there was touched, and the link itself is still just an entry
		expect(await list(outside)).toEqual(['secret.txt'])
		expect(await root(`cat '${outside}/secret.txt'`)).toBe('secret')
		const entries = (await files.list.query({path: '/Home/escape'})).files
		expect(entries.find((file) => file.name === 'out')?.type).toBe('symbolic-link')
	})

	test('deleting a folder removes the links in it and never what they lead to', async () => {
		await root(`
			mkdir -p '${guestHome}/delete-tree/a/b/c'
			echo x > '${guestHome}/delete-tree/a/b/c/file.txt'
			ln -s '${outside}' '${guestHome}/delete-tree/a/link-to-directory'
			ln -s '${outside}/secret.txt' '${guestHome}/delete-tree/a/b/link-to-file'
			chown -R --no-dereference umbrel:umbrel '${guestHome}/delete-tree'
		`)
		const trashed = await umbreld.client.files.trash.mutate({path: '/Home/delete-tree'})
		await expect(umbreld.client.files.delete.mutate({path: trashed})).resolves.toBe(true)
		expect(await list(`${guestHome}`)).not.toContain('delete-tree')
		expect((await umbreld.client.files.list.query({path: '/Trash'})).files.map((file) => file.name)).not.toContain(
			'delete-tree',
		)
		expect(await list(outside)).toEqual(['secret.txt'])
	})

	test('downloading two of the top folders at once zips each under its own name', async () => {
		await upload('/Home/in-home.txt', 'in home')
		await upload('/Home/to-trash.txt', 'in trash')
		await umbreld.client.files.trash.mutate({path: '/Home/to-trash.txt'})
		const zipped = await umbreld.api.get('files/download?path=/Home&path=/Trash', {responseType: 'buffer'})
		const entries = Object.fromEntries(
			new AdmZip(zipped.body).getEntries().map((entry) => [entry.entryName, entry.getData().toString()]),
		)
		expect(entries['home/in-home.txt']).toBe('in home')
		expect(entries['trash/to-trash.txt']).toBe('in trash')
		expect(Object.keys(entries)).not.toContain('trash/in-home.txt')
	})

	test('nothing is left open by downloads and views that are given up on', async () => {
		// Everything umbreld has open, across all of its processes
		const open = async () =>
			Number(
				await root(
					`for pid in $(cat /sys/fs/cgroup/system.slice/umbrel.service/main/cgroup.procs); do ls /proc/$pid/fd; done | wc -l`,
				),
			)
		await root(`
			mkdir -p '${guestHome}/abandoned/small' '${guestHome}/abandoned/large'
			for i in $(seq 1 20); do echo $i > '${guestHome}/abandoned/small/file-'$i; done
			for i in $(seq 1 20); do head -c 4194304 /dev/urandom > '${guestHome}/abandoned/large/file-'$i; done
			mkdir -p '${guestHome}/abandoned/medium'
			for i in $(seq 1 200); do head -c 300000 /dev/urandom > '${guestHome}/abandoned/medium/file-'$i; done
			chown -R umbrel:umbrel '${guestHome}/abandoned'
		`)
		const process = () => root('systemctl show --property MainPID --value umbrel')
		const started = await process()
		const abandon = async (path: string, {afterResponse}: {afterResponse: boolean}) => {
			const request = umbreld.api.stream(path)
			request.on('error', () => {})
			if (afterResponse) await once(request, 'response')
			else await new Promise((resolve) => setTimeout(resolve, 5))
			request.destroy()
		}
		// Let whatever the requests before this left behind settle first
		await new Promise((resolve) => setTimeout(resolve, 3000))
		const before = await open()

		for (let round = 0; round < 15; round++) {
			// A zip that is all sent before anyone reads it, one that is given up
			// on part of the way through, and files given up on before and after
			// they start to arrive
			await abandon('files/download?path=/Home/abandoned/small', {afterResponse: true})
			await abandon('files/download?path=/Home/abandoned/large', {afterResponse: true})
			await abandon('files/download?path=/Home/abandoned/large/file-1', {afterResponse: true})
			await abandon('files/download?path=/Home/abandoned/large/file-2', {afterResponse: false})
			await abandon('files/view?path=/Home/abandoned/large/file-3', {afterResponse: true})
			await abandon('files/view?path=/Home/abandoned/large/file-4', {afterResponse: false})
		}

		// A zip that is being read, given up on at any moment: before it has
		// started, between two of its files, and part of the way through one
		for (let round = 0; round < 120; round++) {
			const request = umbreld.api.stream('files/download?path=/Home/abandoned/medium')
			request.on('error', () => {})
			request.resume()
			await new Promise((resolve) => setTimeout(resolve, Math.random() * (round % 3 === 0 ? 15 : 250)))
			request.destroy()
		}

		await pWaitFor(async () => (await open()) <= before + 2, {interval: 1000, timeout: 30_000})
		// And umbreld is still the same process, serving requests. A file left
		// open ends it once the file is collected, which a busy process soon does.
		for (let request = 0; request < 300; request++)
			await umbreld.client.files.list.query({path: '/Home/abandoned/medium'})
		await expect(umbreld.client.files.list.query({path: '/Home/abandoned'})).resolves.toMatchObject({
			path: '/Home/abandoned',
		})
		expect(await process()).toBe(started)
	})

	test('a member acts on what is shared with them, and on the shared folder itself, as before', async () => {
		const member = await umbreld.client.user.createUser.mutate({name: 'Sharer', password: 'member-password'})
		await root(`
			mkdir -p '${guestHome}/outer/inner/deep' '${guestHome}/single/single' '${guestHome}/movable'
			echo outer > '${guestHome}/outer/file.txt'
			echo inner > '${guestHome}/outer/inner/deep/file.txt'
			echo keep > '${guestHome}/single/single/file.txt'
			echo moved > '${guestHome}/movable/file.txt'
			chown -R umbrel:umbrel '${guestHome}/outer' '${guestHome}/single' '${guestHome}/movable'
		`)
		// A folder, a folder inside it shared on its own as well, and two more
		for (const path of ['/Home/outer', '/Home/outer/inner', '/Home/single', '/Home/movable']) {
			await umbreld.client.files.addMemberShare.mutate({path, sharedWith: [member.userId]})
		}
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({userId: member.userId, password: 'member-password'}))
		const files = umbreld.client.files
		const home = `/Users/${member.userId}`

		try {
			// Reading and writing inside a shared folder, and the folder itself
			expect((await files.list.query({path: '/Home/outer/inner'})).files.map((file) => file.name)).toEqual(['deep'])
			await upload('/Home/outer/inner/uploaded.txt', 'uploaded')
			expect(await root(`cat '${guestHome}/outer/inner/uploaded.txt'`)).toBe('uploaded')

			// Zipping a shared folder with what is beside it keeps each as itself
			const zipped = await umbreld.api.get('files/download?path=/Home/outer/inner&path=/Home/outer/file.txt', {
				responseType: 'buffer',
			})
			const entries = Object.fromEntries(
				new AdmZip(zipped.body).getEntries().map((entry) => [entry.entryName, entry.getData().toString()]),
			)
			expect(entries['inner/deep/file.txt']).toBe('inner\n')
			expect(entries['file.txt']).toBe('outer\n')

			// An archive of a shared folder is made beside it, not in it
			await expect(files.archive.mutate({paths: ['/Home/outer/inner']})).resolves.toBe('/Home/outer/inner.zip')
			expect(await list(`${guestHome}/outer`)).toEqual(['file.txt', 'inner', 'inner.zip'])
			expect(await list(`${guestHome}/outer/inner`)).toEqual(['deep', 'uploaded.txt'])

			// A shared folder can be renamed where the folder it is in is shared too
			await expect(files.rename.mutate({path: '/Home/outer/inner', newName: 'inner-renamed'})).resolves.toBe(
				'/Home/outer/inner-renamed',
			)
			expect(await list(`${guestHome}/outer`)).toEqual(['file.txt', 'inner-renamed', 'inner.zip'])
			// And not where that would put it somewhere that is not shared
			await expect(files.rename.mutate({path: '/Home/single', newName: 'single-renamed'})).rejects.toThrow()

			// Deleting a shared folder removes that folder, not one of its name inside it
			await expect(files.delete.mutate({path: '/Home/single'})).resolves.toBe(true)
			expect(await list(guestHome)).not.toContain('single')

			// Moving one takes it to where it was moved
			await expect(files.move.mutate({path: '/Home/movable', toDirectory: `${home}/Documents`})).resolves.toBe(
				`${home}/Documents/movable`,
			)
			expect(await list(guestHome)).not.toContain('movable')
			expect(await root(`cat '/home/umbrel/umbrel/members/${member.userId}/home/Documents/movable/file.txt'`)).toBe(
				'moved',
			)
		} finally {
			await umbreld.login()
		}
	})

	test('a member reaches nothing of the owner through a link in their own folder', async () => {
		const member = await umbreld.client.user.createUser.mutate({name: 'Member', password: 'member-password'})
		const memberHome = `/home/umbrel/umbrel/members/${member.userId}/home`
		await upload('/Home/owner-only.txt', 'owner only')
		await root(`
			ln -s '${guestHome}' '${memberHome}/owner-home'
			ln -s '${guestHome}/owner-only.txt' '${memberHome}/owner-file.txt'
			mkdir -p '${memberHome}/Documents/own'
			ln -s Documents/own '${memberHome}/own-link'
		`)
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({userId: member.userId, password: 'member-password'}))
		const files = umbreld.client.files
		const home = `/Users/${member.userId}`

		// Their own folder works, through a link too
		await upload(`${home}/own-link/mine.txt`, 'mine')
		expect((await files.list.query({path: `${home}/own-link`})).files.map((file) => file.name)).toEqual(['mine.txt'])

		// The owner's does not, by its own path or through the links
		await expect(files.list.query({path: '/Home'})).rejects.toThrow()
		await expect(files.list.query({path: `${home}/owner-home`})).rejects.toThrow()
		expect(await failure(umbreld.api.get(`files/view?path=${home}/owner-file.txt`))).toBe(404)
		expect(await failure(umbreld.api.get(`files/download?path=${home}/owner-home/owner-only.txt`))).toBe(404)
		expect(await failure(upload(`${home}/owner-home/planted.txt`, 'planted'))).toBe(400)
		await expect(files.copy.mutate({path: `${home}/owner-home/owner-only.txt`, toDirectory: home})).rejects.toThrow()
		await expect(
			files.move.mutate({path: `${home}/own-link/mine.txt`, toDirectory: `${home}/owner-home`}),
		).rejects.toThrow()
		expect(await list(guestHome)).not.toContain('planted.txt')
		expect(await list(guestHome)).not.toContain('mine.txt')
	})

	test('a member is held to the folder shared with them while it is swapped for a link out of Home', async () => {
		// The test before this one ends as a member
		await umbreld.login()
		const member = await umbreld.client.user.createUser.mutate({name: 'Swapped', password: 'member-password'})
		await root(`
			mkdir -p '${guestHome}/swapped-share'
			echo inside > '${guestHome}/swapped-share/inside.txt'
			ln -s '${outside}' '${guestHome}/swapped-share-link'
			chown -R --no-dereference umbrel:umbrel '${guestHome}/swapped-share' '${guestHome}/swapped-share-link'
		`)
		await umbreld.client.files.addMemberShare.mutate({path: '/Home/swapped-share', sharedWith: [member.userId]})
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({userId: member.userId, password: 'member-password'}))

		// What the folder is in is not theirs, but whoever can write there, an
		// app or an SMB client, can keep putting a link at the folder's name
		const swapping = '/run/held-paths-swapping'
		const swap = `mv --exchange --no-target-directory '${guestHome}/swapped-share' '${guestHome}/swapped-share-link'`
		await root(
			`touch ${swapping}; setsid nohup sh -c "while [ -e ${swapping} ]; do ${swap}; done" > /dev/null 2>&1 < /dev/null &`,
		)
		let reached = 0
		try {
			for (let attempt = 0; attempt < 250; attempt++) {
				const listing = await umbreld.client.files.list.query({path: '/Home/swapped-share'}).catch(() => undefined)
				if (listing) {
					reached++
					expect(listing.files.map((file) => file.name)).toEqual(expect.not.arrayContaining(['secret.txt']))
				}
				const viewed = await umbreld.api.get('files/view?path=/Home/swapped-share/secret.txt', {
					responseType: 'text',
					throwHttpErrors: false,
				})
				expect(viewed.statusCode).not.toBe(200)
				await failure(upload(`/Home/swapped-share/planted-${attempt}.txt`, 'planted'))
				await umbreld.client.files.createDirectory.mutate({path: `/Home/swapped-share/made-${attempt}`}).catch(() => {})
			}
		} finally {
			await root(`rm -f ${swapping}; sleep 1`)
			await umbreld.login()
		}

		// The folder was really there for some of the requests, and nothing was
		// read from or written to where the link leads for any of them
		expect(reached).toBeGreaterThan(0)
		expect(await list(outside)).toEqual(['secret.txt'])
	})

	test('a member reaches the folder that was shared with them, and never where a link at its name leads', async () => {
		const member = await umbreld.client.user.createUser.mutate({name: 'Relinked', password: 'member-password'})
		const folder = `${guestHome}/relinked`
		await root(`
			mkdir -p '${folder}/shared' '${folder}/private' '${folder}/outer/inner'
			echo shared > '${folder}/shared/shared.txt'
			echo private > '${folder}/private/private.txt'
			echo inner > '${folder}/outer/inner/inner.txt'
			chown -R umbrel:umbrel '${folder}'
		`)
		for (const path of ['/Home/relinked/shared', '/Home/relinked/outer', '/Home/relinked/outer/inner']) {
			await umbreld.client.files.addMemberShare.mutate({path, sharedWith: [member.userId]})
		}
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({userId: member.userId, password: 'member-password'}))
		const files = umbreld.client.files
		const names = async (path: string) => (await files.list.query({path})).files.map((file) => file.name)
		// Everything a member can do with a path gets nowhere with this one
		const refused = async (path: string, name: string) => {
			await expect(files.list.query({path})).rejects.toThrow()
			await expect(files.createDirectory.mutate({path: `${path}/made`})).rejects.toThrow()
			expect(await failure(upload(`${path}/planted.txt`, 'planted'))).not.toBeUndefined()
			expect(await failure(umbreld.api.get(`files/view?path=${path}/${name}`))).not.toBeUndefined()
			expect(await failure(umbreld.api.get(`files/download?path=${path}/${name}`))).not.toBeUndefined()
			await expect(files.delete.mutate({path: `${path}/${name}`})).rejects.toThrow()
		}
		try {
			expect(await names('/Home/relinked/shared')).toEqual(['shared.txt'])

			// A link to another of the owner's folders is put at its name, in one
			// step, which leaves the share in place. What was shared is the folder,
			// and the link leads to one that was not.
			const swap = `mv --exchange --no-target-directory '${folder}/shared' '${folder}/shared-link'`
			await root(`ln -s private '${folder}/shared-link' && ${swap}`)
			await refused('/Home/relinked/shared', 'private.txt')
			expect(await list(`${folder}/private`)).toEqual(['private.txt'])

			// With the folder back where it was shared, it is reached again
			await root(swap)
			expect(await names('/Home/relinked/shared')).toEqual(['shared.txt'])

			// A file of the owner's put at its name is no more what was shared
			const swapFile = `mv --exchange --no-target-directory '${folder}/shared' '${folder}/private/private.txt'`
			await root(swapFile)
			await refused('/Home/relinked/shared', 'private.txt')
			expect(await failure(umbreld.api.get('files/view?path=/Home/relinked/shared'))).not.toBeUndefined()
			expect(await failure(umbreld.api.get('files/download?path=/Home/relinked/shared'))).not.toBeUndefined()
			await root(swapFile)
			expect(await names('/Home/relinked/shared')).toEqual(['shared.txt'])

			// A folder shared inside another that is shared, which the member can
			// move away themselves, with a link then put where it was
			await files.rename.mutate({path: '/Home/relinked/outer/inner', newName: 'inner-moved'})
			await root(`ln -s ../private '${folder}/outer/inner'`)
			await refused('/Home/relinked/outer/inner', 'private.txt')
			expect(await list(`${folder}/private`)).toEqual(['private.txt'])
		} finally {
			await umbreld.login()
		}
	})
})
