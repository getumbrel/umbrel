// A directory umbreld holds open, so that what it does there can't be
// redirected.
//
// umbreld is root, and it works in folders that users, apps and SMB clients
// can all write to. Checking a path and then using it by name leaves a gap
// between the two, in which any of them can replace a folder on the way with
// a link. umbreld then reads or writes wherever that link leads, as root.
//
// A held directory has no such gap. Its entries are named through the open
// directory, which is the same directory whatever happens to the names that
// led to it.
//
// What a request may reach is a held directory too, and a path is followed
// down from it one name at a time, each directory on the way held in turn. A
// link on the way is read and followed the same way, by umbreld and not by
// the kernel. So there is no name that is looked up once to be checked and
// again to be used, and no way to somewhere that was not reached from the
// directory the request started in.

import {constants} from 'node:fs'
import {
	lstat,
	mkdir,
	open,
	opendir,
	readdir,
	readlink,
	realpath,
	rmdir,
	unlink,
	type FileHandle,
} from 'node:fs/promises'
import {availableParallelism} from 'node:os'
import nodePath from 'node:path'

import PQueue from 'p-queue'

import {sandboxed} from './sandbox.ts'

// What `sandboxed()` takes in place of a path, to show a command something
// umbreld holds open
export type HeldPath = {path: string; descriptor: number}

// Where a command that removes what is in a held directory sees it
const HELD = '/held'

// As many links as the kernel follows on the way down one path
const MOST_LINKS = 40

// As many directories deep as a path by name can go: the kernel takes 4096
// bytes of path, and a name and its slash are two of them at least. Each one
// on the way down is held open, so this is also the most a walk holds.
const MOST_DEEP = 2048

// The names in a path
const namesIn = (path: string) => path.split('/').filter((name) => name !== '' && name !== '.')

const escapes = (path: string) => new Error(`[escapes-base] '${path}' leads out of what may be reached`)

// Commands that remove what is in a held directory wait for one another past
// this many at once. Deleting a thousand folders together is then not a
// thousand sandboxes together.
const removals = new PQueue({concurrency: 2 * availableParallelism()})

// What a name fails with where there can be nothing of that name to follow:
// it is not there, is no directory, or is longer than a name can be
const NOTHING_THERE = new Set(['ENOENT', 'ENOTDIR', 'ENAMETOOLONG'])

// Where the link at `entry` leads, or nothing where what is there is no link.
// A link is followed here by reading it, as text. One whose target is not
// text leads somewhere other than what would be read, so it is refused like
// one that leads out of what `path` is followed down from.
const linkAt = async (entry: string, path: string) => {
	const target = await readlink(entry, {encoding: 'buffer'}).catch((error: NodeJS.ErrnoException) => {
		if (error.code !== 'EINVAL' && !NOTHING_THERE.has(error.code ?? '')) throw error
	})
	if (!target) return undefined
	const text = target.toString()
	if (!Buffer.from(text).equals(target)) throw escapes(path)
	return text
}

// What a step failed with, or nothing where it did not fail
const failure = (step: Promise<unknown>) =>
	step.then(
		() => undefined,
		(error: NodeJS.ErrnoException) => error,
	)

// What a handle holds open, as a path. Only Linux can name a file through an
// open descriptor. umbreld runs nowhere else, but its unit tests do, and there
// what is held goes by the path it was opened at.
export const heldPath = (handle: FileHandle, openedAt: string) =>
	process.platform === 'linux' ? `/proc/self/fd/${handle.fd}` : openedAt

export class HeldDirectory {
	#handle: FileHandle

	// The directory itself, as a path
	readonly path: string

	constructor(handle: FileHandle, openedAt: string) {
		this.#handle = handle
		this.path = heldPath(handle, openedAt)
	}

	// An entry of the directory, as a path. It names whatever has that name
	// when it is used, which can be a link put there since. An operation that
	// would follow one has to refuse to, or have it followed by descendToEntry().
	entry(name: string) {
		if (name === '' || name === '.' || name === '..' || name.includes('/')) throw new Error(`[invalid-name] '${name}'`)
		return `${this.path}/${name}`
	}

	// The entry of the directory that a path leads to: the one with its name
	entryAt(path: string) {
		return this.entry(nodePath.basename(path))
	}

	// The directory for a sandboxed command, which sees it at `path`
	at(path: string): HeldPath {
		return {path, descriptor: this.#handle.fd}
	}

	// Holds a directory inside this one. A link is refused, so what is held
	// is in this directory and nowhere else.
	async hold(name: string) {
		const flags = constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW
		return new HeldDirectory(await open(this.entry(name), flags), this.entry(name))
	}

	// Holds the directory that `path` leads to from this one.
	//
	// It is followed down a name at a time, and each directory on the way is
	// held before the next name is looked up in it. `..` goes back to the one
	// held before, and there is none before this one. A link is followed by
	// reading where it leads and going on from the directory it is in, or from
	// this one where it names a place inside this one in full. Nothing else is
	// followed, so wherever this ends, it got there from this directory.
	//
	// `followLinks: false` refuses a link instead. `existing: true` stops at the
	// first name that is not there, is no directory, is too long or too deep
	// to be one or is a link that leads round in a circle, and holds where it
	// got to. Nothing else that goes wrong counts as the path ending there.
	async descend(path: string, options: {followLinks?: boolean; existing?: boolean} = {}) {
		return (await this.#descend(path, options)).directory
	}

	// Follows `path` down the same way to the entry it names: the directory that
	// is in, held, and the entry's name there. The entry is whatever has that
	// name when it is used. With `followEntry`, an entry that is a link is
	// followed too, to what it leads to in the end.
	async descendToEntry(path: string, {followEntry = false} = {}) {
		const {directory, name} = await this.#descend(path, {toEntry: true, followEntry})
		if (name !== undefined) return {directory, name, path: directory.entry(name)}
		await directory.close()
		throw Object.assign(new Error(`EISDIR: '${path}' leads to a directory and not to an entry of one`), {
			code: 'EISDIR',
		})
	}

	async #descend(
		path: string,
		{followLinks = true, existing = false, toEntry = false, followEntry = false} = {},
	): Promise<{directory: HeldDirectory; name?: string}> {
		const names = namesIn(path)
		// The directories from this one down to where the walk is, each held
		const held: HeldDirectory[] = []
		const reached = async () => held.pop() ?? (await holdDirectory(this.path))
		let followed = 0
		try {
			while (names.length > 0) {
				const name = names.shift()!
				const directory = held.at(-1) ?? this
				if (name === '..') {
					if (held.length === 0) throw escapes(path)
					await held.pop()!.close()
					continue
				}
				let link: string | undefined
				if (toEntry && names.length === 0) {
					if (followEntry) link = await linkAt(directory.entry(name), path)
					if (link === undefined) return {directory: await reached(), name}
				} else {
					if (held.length >= MOST_DEEP) {
						if (existing) break
						throw Object.assign(new Error(`ENAMETOOLONG: '${path}' goes deeper than a path can`), {
							code: 'ENAMETOOLONG',
						})
					}
					const below = await directory.hold(name).catch((refused: NodeJS.ErrnoException) => refused)
					if (below instanceof HeldDirectory) {
						held.push(below)
						continue
					}
					// What can't be held is a link, something else that is no
					// directory, or nothing at all
					if (followLinks) link = await linkAt(directory.entry(name), path)
					if (link === undefined) {
						if (existing && NOTHING_THERE.has(below.code ?? '')) break
						throw below
					}
				}
				if (++followed > MOST_LINKS) {
					if (existing) break
					throw Object.assign(new Error(`ELOOP: too many links on the way down '${path}'`), {code: 'ELOOP'})
				}
				if (link.startsWith('/')) {
					// A link that names a place in full is followed down from this
					// directory, where that place is inside it. Where this directory is
					// only decides which names are followed, and never what is reached.
					const location = await this.#location()
					if (link !== location && !link.startsWith(`${location}/`)) throw escapes(path)
					link = link.slice(location.length)
					for (const above of held.splice(0)) await above.close()
				}
				names.unshift(...namesIn(link))
			}
			return {directory: await reached()}
		} finally {
			for (const above of held) await above.close()
		}
	}

	// Where the directory is by now. The kernel is asked, as its name may lead
	// elsewhere since.
	async #location() {
		return process.platform === 'linux' ? readlink(this.path) : realpath(this.path)
	}

	// The name of every entry
	async *names() {
		for await (const {name} of await opendir(this.path)) yield name
	}

	// Removes an entry, with everything in it where it is a directory. An entry
	// that is already gone is not an error.
	//
	// A file, a link or an empty directory goes in one step on its name. A
	// directory with something in it is removed by `rm`, in a sandbox that holds
	// this directory and nothing else. Whatever is done to the names in there
	// meanwhile, nothing outside it is removed. `rm` leaves alone what is
	// mounted inside, and then fails.
	async remove(name: string) {
		const entry = this.entry(name)
		const refused = await failure(unlink(entry))
		if (!refused || refused.code === 'ENOENT') return
		// What unlink refuses this way is a directory: EISDIR on Linux
		if (refused.code !== 'EISDIR' && refused.code !== 'EPERM') throw refused
		const full = await failure(rmdir(entry))
		if (!full || full.code === 'ENOENT') return
		// It was no directory after all: unlink refused it for its own reasons
		if (full.code === 'ENOTDIR') throw refused
		// Anything else than something being in it is final, above all that
		// something is mounted on it
		if (!['ENOTEMPTY', 'EEXIST', 'EPERM'].includes(full.code ?? '')) throw full
		await this.#run('rm', ['--recursive', '--force', '--one-file-system', '--', `${HELD}/${name}`])
	}

	// Removes everything in the directory, the same way
	async empty() {
		const everything = [HELD, '-mindepth', '1', '-xdev', '-ignore_readdir_race', '-delete']
		await this.#run('find', everything).catch(async (error) => {
			// Whatever else is emptying it takes entries from under `find`, which
			// reports each. With nothing left, it is as empty as was asked for.
			if ((await readdir(this.path)).length > 0) throw error
		})
	}

	// Runs a command on the directory, which is all it sees, at HELD
	async #run(command: string, arguments_: string[]) {
		const held = {network: false, gpu: false, user: 'root' as const, readablePaths: [], writablePaths: [this.at(HELD)]}
		await removals.add(() => sandboxed(command, arguments_, held))
	}

	// Makes what was done to the directory's entries durable
	async sync() {
		await this.#handle.sync()
	}

	async close() {
		await this.#handle.close()
	}

	async [Symbol.asyncDispose]() {
		await this.close()
	}
}

// Holds the directory at `path`, which is looked up by name. That is for a
// directory of umbreld's own, where nobody else can put a link on the way.
// Anywhere else is reached from one of those: see HeldDirectory.descend().
export async function holdDirectory(path: string) {
	return new HeldDirectory(await open(path, constants.O_RDONLY | constants.O_DIRECTORY), path)
}

// Holds the directory at `path`, making what is missing of it. `hold` holds
// as much of it as is there already, and what is made is made inside that.
export async function holdDirectoryMaking(path: string, hold: (existing: string) => Promise<HeldDirectory>) {
	const missing: string[] = []
	const exists = (path: string) =>
		lstat(path).then(
			() => true,
			() => false,
		)
	while (path !== nodePath.dirname(path) && !(await exists(path))) {
		missing.unshift(nodePath.basename(path))
		path = nodePath.dirname(path)
	}
	let directory = await hold(path)
	for (const name of missing) {
		try {
			await mkdir(directory.entry(name)).catch((error) => {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
			})
			const made = await directory.hold(name)
			await directory.close()
			directory = made
		} catch (error) {
			await directory.close()
			throw error
		}
	}
	return directory
}
