import {expect, beforeAll, beforeEach, afterAll, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

// Runs a script on the device with umbreld's own held directories and
// sandbox, and returns what it printed as JSON
const guestRunner = '/root/run-held.mjs'
const runner = `
import fs from 'node:fs/promises'
import {holdDirectory, holdDirectoryMaking} from '/opt/umbreld/source/modules/utilities/held-directory.ts'
import {sandboxed} from '/opt/umbreld/source/modules/utilities/sandbox.ts'

const base = '/root/held/base'
const outside = '/root/held/outside'
const caught = (run) => run().then(() => 'ok', (error) => error.code ?? error.message)
const list = async (path) => (await fs.readdir(path)).sort()
const scenario = new Function('context', 'return (async () => {' + process.argv[2] + '})()')
// Where a held directory is, from the folder the tests work in, and closed
const where = async (directory) => {
	const location = await fs.readlink(directory.path)
	await directory.close()
	return location.replace('/root/held/', '')
}
const result = await scenario({fs, holdDirectory, holdDirectoryMaking, sandboxed, base, outside, caught, list, where})
process.stdout.write(JSON.stringify(result))
`

describe('held directories', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>

	// Runs the body of an async function on the device, with the helpers above
	// in `context`, and returns what it returned
	const run = async (script: string) => {
		const output = await umbreld.vm.sshAsRoot(`node ${guestRunner} '${script.replaceAll("'", `'\\''`)}' 2>&1`)
		try {
			return JSON.parse(output)
		} catch {
			throw new Error(`The script on the device failed: ${output}`)
		}
	}

	beforeAll(async () => {
		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.vm.sshAsRoot(`cat > ${guestRunner} <<'RUNNER'\n${runner}\nRUNNER`)
	})

	afterAll(async () => await umbreld?.cleanup())

	// A folder with a file and a subfolder in it, another beside it, and
	// something outside both that nothing here may touch
	beforeEach(async () => {
		await umbreld.vm.sshAsRoot(`
			rm -rf /root/held
			mkdir -p /root/held/base/folder/sub /root/held/base/other /root/held/outside
			echo inside > /root/held/base/folder/file.txt
			echo secret > /root/held/outside/secret.txt
		`)
	})

	test('follows a path down from the directory it holds, links included, and never out of it', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, where} = context
			const link = (target, at) => fs.symlink(target, base + '/' + at)
			await link('folder/sub', 'down')
			await link('../folder', 'other/across')
			await link(base + '/folder/sub', 'in-full')
			await link('down', 'again')
			await link('folder/sub/..', 'back-up')
			await link(outside, 'out')
			await link('../outside', 'above')
			await link('../base/folder', 'away-and-back')
			await link(base + '/../outside', 'in-full-above')
			await link('around', 'around')
			await link('nothing', 'dangling')
			// A target that is bytes and no text: read as text it names nothing,
			// while the kernel follows it out through the folder of that name
			await fs.mkdir(Buffer.concat([Buffer.from(base + '/'), Buffer.from([0xff])]))
			await fs.symlink(Buffer.concat([Buffer.from([0xff]), Buffer.from('/../../outside')]), base + '/bytes')
			const home = await holdDirectory(base)
			const reached = {}
			const paths = ['', 'folder/sub', 'down', 'other/across/sub', 'in-full', 'again', 'back-up', 'folder/./sub//']
			for (const path of paths) reached[path] = await where(await home.descend(path))
			const refused = {}
			const out = ['out', 'out/x', 'above', 'away-and-back', 'in-full-above', '..', 'folder/../..', 'bytes', 'around']
			for (const path of [...out, 'dangling', 'folder/file.txt', 'folder/file.txt/x', 'missing/x']) {
				refused[path] = await caught(() => home.descend(path))
			}
			const result = {
				reached,
				refused,
				// A link is refused where none may be followed
				unfollowed: await caught(() => home.descend('down', {followLinks: false})),
				plain: await where(await home.descend('folder/sub', {followLinks: false})),
				// As far as a path is there
				toFile: await where(await home.descend('folder/file.txt', {existing: true})),
				toMissing: await where(await home.descend('folder/new/deeper', {existing: true})),
				toDangling: await where(await home.descend('dangling/x', {existing: true})),
				toCircle: await where(await home.descend('folder/../around/x', {existing: true})),
				// A name longer than a name can be is not there either
				toLongName: await where(await home.descend('folder/' + 'x'.repeat(300) + '/y', {existing: true})),
				toOutside: await caught(() => home.descend('out/x', {existing: true})),
				toBytes: await caught(() => home.descend('bytes/secret.txt', {existing: true})),
				byName: (await fs.readFile(base + '/bytes/secret.txt', 'utf8')).trim(),
			}
			await home.close()
			return result
		`)
		expect(result.reached).toEqual({
			'': 'base',
			'folder/sub': 'base/folder/sub',
			down: 'base/folder/sub',
			'other/across/sub': 'base/folder/sub',
			'in-full': 'base/folder/sub',
			again: 'base/folder/sub',
			'back-up': 'base/folder',
			'folder/./sub//': 'base/folder/sub',
		})
		for (const path of ['out', 'out/x', 'above', 'away-and-back', 'in-full-above', '..', 'folder/../..', 'bytes']) {
			expect(result.refused[path], path).toMatch(/escapes-base/)
		}
		expect(result.refused).toMatchObject({
			around: 'ELOOP',
			dangling: 'ENOENT',
			'folder/file.txt': 'ENOTDIR',
			'folder/file.txt/x': 'ENOTDIR',
			'missing/x': 'ENOENT',
		})
		expect(result.unfollowed).toBe('ENOTDIR')
		expect(result.plain).toBe('base/folder/sub')
		expect(result.toFile).toBe('base/folder')
		expect(result.toMissing).toBe('base/folder')
		expect(result.toDangling).toBe('base')
		expect(result.toCircle).toBe('base')
		expect(result.toLongName).toBe('base/folder')
		expect(result.toOutside).toMatch(/escapes-base/)
		// By name the link does lead out, and the walk refuses it all the same
		expect(result.byName).toBe('secret')
		expect(result.toBytes).toMatch(/escapes-base/)
	})

	test('goes no deeper than a path by name can, and holds nothing open afterwards', async () => {
		// 2060 folders, one inside the other, which only a walk can reach, with
		// a file to tell the 2048th by
		await umbreld.vm.sshAsRoot(
			`python3 -c 'import os
os.chdir("/root/held/base")
for level in range(1, 2061):
    os.mkdir("d"); os.chdir("d")
    if level == 2048: open("deepest", "w").close()'`,
		)
		const result = await run(`
			const {fs, holdDirectory, base, caught, list} = context
			const home = await holdDirectory(base)
			const open = async () => (await fs.readdir('/proc/self/fd')).length
			const before = await open()
			const down = (levels) => Array(levels).fill('d').join('/')
			const holding = async (directory) => {
				const names = await list(directory.path)
				await directory.close()
				return names
			}
			const result = {
				reached: await holding(await home.descend(down(2048))),
				tooDeep: await caught(() => home.descend(down(2049))),
				entry: await caught(() => home.descendToEntry(down(2050))),
				// As far as a path goes, that is where it ends
				existing: await holding(await home.descend(down(2055), {existing: true})),
				leftOpen: (await open()) - before,
			}
			await home.close()
			return result
		`)
		expect(result).toEqual({
			reached: ['d', 'deepest'],
			tooDeep: 'ENAMETOOLONG',
			entry: 'ENAMETOOLONG',
			existing: ['d', 'deepest'],
			leftOpen: 0,
		})
	})

	test('never follows a path out of the directory it holds while a folder on the way is swapped for a link', async () => {
		await umbreld.vm.sshAsRoot(`
			mkdir -p /root/held/base/swapped/in
			ln -s /root/held/outside /root/held/base/link
			mkdir /root/held/outside/in
			nohup sh -c 'while :; do mv --exchange -T /root/held/base/swapped /root/held/base/link; done' >/dev/null 2>&1 &
			echo $! > /root/held/swapping
		`)
		const result = await run(`
			const {fs, holdDirectory, base, where} = context
			const home = await holdDirectory(base)
			const reached = {inside: 0, outside: 0, refused: 0}
			for (let attempt = 0; attempt < 3000; attempt++) {
				try {
					const location = await where(await home.descend('swapped/in'))
					reached[location.startsWith('base/') ? 'inside' : 'outside']++
				} catch {
					reached.refused++
				}
			}
			await home.close()
			return {reached, descriptors: (await fs.readdir('/proc/self/fd')).length}
		`).finally(() => umbreld.vm.sshAsRoot('kill $(cat /root/held/swapping)'))
		expect(result.reached.outside).toBe(0)
		// The swap was really under way: both outcomes were seen
		expect(result.reached.inside).toBeGreaterThan(0)
		expect(result.reached.refused).toBeGreaterThan(0)
		// Nothing held on the way down stays open
		expect(result.descriptors).toBeLessThan(40)
	})

	test('keeps acting on the directory it holds once a link is put at its name', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, list} = context
			const folder = await holdDirectory(base + '/folder')
			const other = await holdDirectory(base + '/other')

			// The name now leads outside
			await fs.rename(base + '/folder', base + '/folder-moved')
			await fs.symlink(outside, base + '/folder')

			// Everything a request does with a path
			await fs.mkdir(folder.entry('made'))
			await fs.writeFile(folder.entry('written.txt'), 'written')
			await fs.link(folder.entry('written.txt'), folder.entry('linked.txt'))
			await fs.rename(folder.entry('linked.txt'), other.entry('moved.txt'))
			await fs.unlink(folder.entry('file.txt'))
			const read = await fs.readFile(folder.entryAt('/anywhere/else/written.txt'), 'utf8')
			const names = []
			for await (const name of folder.names()) names.push(name)
			await folder.sync()
			await folder.close()
			await other.close()
			return {
				read,
				names: names.sort(),
				moved: await list(base + '/folder-moved'),
				other: await list(base + '/other'),
				outside: await list(outside),
			}
		`)
		expect(result.read).toBe('written')
		expect(result.names).toEqual(['made', 'sub', 'written.txt'])
		expect(result.moved).toEqual(['made', 'sub', 'written.txt'])
		expect(result.other).toEqual(['moved.txt'])
		// Nothing was read from or written to where the link leads
		expect(result.outside).toEqual(['secret.txt'])
	})

	test('names only entries of the directory itself', async () => {
		const result = await run(`
			const {holdDirectory, base, caught} = context
			const folder = await holdDirectory(base + '/folder')
			const refused = {}
			for (const name of ['.', '..', '', 'sub/..', '../other', '/etc']) {
				refused[name] = await caught(async () => folder.entry(name))
			}
			await folder.close()
			return refused
		`)
		for (const name of ['.', '..', '', 'sub/..', '../other', '/etc']) expect(result[name]).toMatch(/invalid-name/)
	})

	test('holds a directory inside it only where that is no link', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, list} = context
			await fs.symlink(outside, base + '/folder/link')
			const folder = await holdDirectory(base + '/folder')
			const sub = await folder.hold('sub')
			await fs.writeFile(sub.entry('in-sub.txt'), 'x')
			await sub.close()
			const link = await caught(() => folder.hold('link'))
			const file = await caught(() => folder.hold('file.txt'))
			await folder.close()
			return {sub: await list(base + '/folder/sub'), link, file}
		`)
		expect(result.sub).toEqual(['in-sub.txt'])
		expect(result.link).toBe('ENOTDIR')
		expect(result.file).toBe('ENOTDIR')
	})

	test('removes an entry and everything in it, and never what a link in it leads to', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, list} = context
			await fs.mkdir(base + '/folder/sub/deep/deeper', {recursive: true})
			await fs.writeFile(base + '/folder/sub/deep/deeper/file', 'x')
			await fs.symlink(outside, base + '/folder/sub/link-to-directory')
			await fs.symlink(outside + '/secret.txt', base + '/folder/link-to-file')
			await fs.mkdir(base + '/folder/unreadable', {mode: 0o000})
			// A name that is bytes and no text, which Linux allows
			await fs.writeFile(Buffer.concat([Buffer.from(base + '/folder/sub/caf'), Buffer.from([0xe9])]), 'x')
			const home = await holdDirectory(base)
			await home.remove('folder')
			// One that is already gone is fine, and a file, a link or an empty
			// directory goes as itself
			const missing = await caught(() => home.remove('folder'))
			await fs.symlink(outside, base + '/link')
			await home.remove('link')
			await fs.mkdir(base + '/empty')
			await home.remove('empty')
			await home.close()
			return {missing, base: await list(base), outside: await list(outside)}
		`)
		expect(result.missing).toBe('ok')
		expect(result.base).toEqual(['other'])
		expect(result.outside).toEqual(['secret.txt'])
	})

	test('removes a folder that is being removed by another at the same time', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, caught, list} = context
			for (let folder = 0; folder < 50; folder++) {
				await fs.mkdir(base + '/folder/tree/' + folder, {recursive: true})
				for (let file = 0; file < 50; file++) await fs.writeFile(base + '/folder/tree/' + folder + '/' + file, 'x')
			}
			const first = await holdDirectory(base)
			const second = await holdDirectory(base)
			const outcomes = await Promise.all([
				caught(() => first.remove('folder')),
				caught(() => second.remove('folder')),
			])
			await first.close()
			await second.close()
			return {outcomes, base: await list(base)}
		`)
		expect(result.outcomes).toEqual(['ok', 'ok'])
		expect(result.base).toEqual(['other'])
	})

	test('leaves what is mounted inside a folder alone, and fails to remove the folder', async () => {
		await umbreld.vm.sshAsRoot(`
			mkdir -p /root/held/base/folder/mounted /root/held/base/mountpoint
			mount -t tmpfs none /root/held/base/folder/mounted
			mount -t tmpfs none /root/held/base/mountpoint
			echo kept > /root/held/base/folder/mounted/kept.txt
			echo kept > /root/held/base/mountpoint/kept.txt
		`)
		try {
			const result = await run(`
				const {fs, holdDirectory, base, caught, list} = context
				const home = await holdDirectory(base)
				// Something mounted further down, and the folder being one itself
				const inside = await caught(() => home.remove('folder'))
				const itself = await caught(() => home.remove('mountpoint'))
				const emptied = await caught(() => home.empty())
				await home.close()
				return {
					inside,
					itself,
					emptied,
					mounted: await list(base + '/folder/mounted'),
					mountpoint: await list(base + '/mountpoint'),
					base: await list(base),
				}
			`)
			expect(result.inside).not.toBe('ok')
			expect(result.itself).toBe('EBUSY')
			expect(result.emptied).not.toBe('ok')
			expect(result.mounted).toEqual(['kept.txt'])
			expect(result.mountpoint).toEqual(['kept.txt'])
			// Everything else did go
			expect(result.base).toEqual(['folder', 'mountpoint'])
		} finally {
			await umbreld.vm.sshAsRoot('umount /root/held/base/folder/mounted /root/held/base/mountpoint')
		}
	})

	test('empties a directory of everything in it, and never of what a link in it leads to', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, list} = context
			await fs.mkdir(base + '/folder/sub/deep', {recursive: true})
			await fs.writeFile(base + '/folder/sub/deep/file', 'x')
			await fs.writeFile(base + '/folder/.hidden', 'x')
			await fs.writeFile(Buffer.concat([Buffer.from(base + '/folder/caf'), Buffer.from([0xe9])]), 'x')
			await fs.symlink(outside, base + '/folder/link-to-directory')
			await fs.mkdir(base + '/folder/unreadable', {mode: 0o000})
			const folder = await holdDirectory(base + '/folder')
			// Two at once, and then one more with nothing left to remove
			const outcomes = await Promise.all([caught(() => folder.empty()), caught(() => folder.empty())])
			outcomes.push(await caught(() => folder.empty()))
			await folder.close()
			return {outcomes, folder: await list(base + '/folder'), base: await list(base), outside: await list(outside)}
		`)
		expect(result.outcomes).toEqual(['ok', 'ok', 'ok'])
		expect(result.folder).toEqual([])
		expect(result.base).toEqual(['folder', 'other'])
		expect(result.outside).toEqual(['secret.txt'])
	})

	test('follows a path down from the directory it holds, and not from what is at its name by then', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, where} = context
			await fs.symlink(base + '/folder/sub', base + '/folder/in-full')
			// What may be reached is the folder. A link out is then put at its name.
			const folder = await holdDirectory(base + '/folder')
			await fs.rename(base + '/folder', base + '/folder-moved')
			await fs.symlink(outside, base + '/folder')
			const result = {
				itself: await where(await folder.descend('')),
				below: await where(await folder.descend('sub')),
				// A link that names in full where the folder was leads elsewhere now
				inFull: await caught(() => folder.descend('in-full')),
				secret: await caught(() => folder.descendToEntry('secret.txt').then(({path}) => fs.readFile(path))),
			}
			await folder.close()
			return result
		`)
		expect(result.itself).toBe('base/folder-moved')
		expect(result.below).toBe('base/folder-moved/sub')
		expect(result.inFull).toMatch(/escapes-base/)
		expect(result.secret).toBe('ENOENT')
	})

	test('makes what is missing of a directory inside what it holds', async () => {
		const result = await run(`
			const {fs, holdDirectory, holdDirectoryMaking, base, outside, caught, list} = context
			const hold = async (existing) => {
				const home = await holdDirectory(base)
				try {
					return await home.descend(existing.slice(base.length))
				} finally {
					await home.close()
				}
			}
			const made = await holdDirectoryMaking(base + '/folder/new/deeper/deepest', hold)
			await fs.writeFile(made.entry('file.txt'), 'x')
			await made.close()
			const existing = await holdDirectoryMaking(base + '/folder/sub', hold)
			await existing.close()

			// A link on the way that leads outside is refused, and nothing is made there
			await fs.symlink(outside, base + '/link')
			const throughLink = await caught(() => holdDirectoryMaking(base + '/link/new/deeper', hold))
			return {
				made: await list(base + '/folder/new/deeper/deepest'),
				throughLink,
				outside: await list(outside),
			}
		`)
		expect(result.made).toEqual(['file.txt'])
		expect(result.throughLink).toMatch(/escapes-base/)
		expect(result.outside).toEqual(['secret.txt'])
	})

	test('names an entry through the directory it is in, and follows one that is a link only when told to', async () => {
		const result = await run(`
			const {fs, holdDirectory, base, outside, caught, where} = context
			await fs.symlink('folder/file.txt', base + '/to-file')
			await fs.symlink('to-file', base + '/to-link')
			await fs.symlink(outside + '/secret.txt', base + '/to-secret')
			await fs.symlink('folder/sub/..', base + '/to-directory')
			const home = await holdDirectory(base)
			const entry = async (path, options) => {
				const {directory, name} = await home.descendToEntry(path, options)
				return (await where(directory)) + ' ' + name
			}
			const file = await home.descendToEntry('folder/file.txt')
			const read = await fs.readFile(file.path, 'utf8')
			await file.directory.close()
			const result = {
				read: read.trim(),
				file: await entry('folder/file.txt'),
				link: await entry('to-file'),
				followed: await entry('to-file', {followEntry: true}),
				followedTwice: await entry('to-link', {followEntry: true}),
				// One that leads outside is an entry like any other, until it is followed
				secret: await entry('to-secret'),
				followedOut: await caught(() => entry('to-secret', {followEntry: true})),
				missing: await entry('folder/new.txt'),
				// The directory itself is no entry of it
				itself: await caught(() => entry('')),
				directory: await caught(() => entry('to-directory', {followEntry: true})),
			}
			await home.close()
			return result
		`)
		expect(result).toEqual({
			read: 'inside',
			file: 'base/folder file.txt',
			link: 'base to-file',
			followed: 'base/folder file.txt',
			followedTwice: 'base/folder file.txt',
			secret: 'base to-secret',
			followedOut: expect.stringMatching(/escapes-base/),
			missing: 'base/folder new.txt',
			itself: 'EISDIR',
			directory: 'EISDIR',
		})
	})

	test('shows a sandboxed command the directory it holds, not what is at its name by then', async () => {
		const result = await run(`
			const {fs, holdDirectory, sandboxed, base, outside, list} = context
			const folder = await holdDirectory(base + '/folder')
			const other = await holdDirectory(base + '/other')
			await fs.rename(base + '/folder', base + '/folder-moved')
			await fs.symlink(outside, base + '/folder')
			await fs.rename(base + '/other', base + '/other-moved')
			await fs.symlink(outside, base + '/other')
			const policy = {network: false, gpu: false, user: 'root'}
			const script = 'ls ' + base + '/folder; cp ' + base + '/folder/file.txt ' + base + '/other/copied.txt; ' +
				'(echo x > ' + base + '/folder/refused.txt) 2>/dev/null || echo read-only'
			const held = await sandboxed('sh', ['-c', script], {
				...policy,
				readablePaths: [folder.at(base + '/folder')],
				writablePaths: [other.at(base + '/other')],
			})
			// By name, the same command is shown where the links lead
			const named = await sandboxed('sh', ['-c', 'ls ' + base + '/folder'], {
				...policy,
				readablePaths: [base + '/folder'],
				writablePaths: [],
			})
			await folder.close()
			await other.close()
			return {
				held: held.stdout.split('\\n'),
				named: named.stdout.split('\\n'),
				other: await list(base + '/other-moved'),
				outside: await list(outside),
			}
		`)
		expect(result.held).toEqual(['file.txt', 'sub', 'read-only'])
		expect(result.named).toEqual(['secret.txt'])
		expect(result.other).toEqual(['copied.txt'])
		expect(result.outside).toEqual(['secret.txt'])
	})
})
