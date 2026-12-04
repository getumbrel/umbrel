import {once} from 'node:events'
import {constants} from 'node:fs'
import {lstat, open, readlink, stat} from 'node:fs/promises'

import archiver from 'archiver'
import compressible from 'compressible'
import fse from 'fs-extra'
import mime from 'mime-types'
import nodePath from 'node:path'
import {Readable, type Writable} from 'node:stream'
import {pipeline} from 'node:stream/promises'

import type Umbreld from '../../index.ts'
import type {PublishedFileRevision} from './file-index-enrichment.ts'
import {OWNER_USER_ID} from '../user/constants.ts'
import type {HeldDirectory} from '../utilities/held-directory.ts'
import {GiB, sandboxed} from '../utilities/sandbox.ts'

type ZipEntryData = archiver.EntryData & {store?: boolean; type?: 'symlink'; linkname?: string}

export default class Archive {
	#umbreld: Umbreld
	logger: Umbreld['logger']

	constructor(umbreld: Umbreld) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(`files:${name.toLocaleLowerCase()}`)
	}

	// No background tasks
	async start() {}
	async stop() {}

	// Get the name for a zip archive based on it's contents
	zipName(files: string[], {defaultName = 'Archive.zip'} = {}) {
		if (files.length === 1) return `${nodePath.basename(files[0])}.zip`
		return defaultName
	}

	// Decide whether to skip ZIP deflate compression for a file.
	// We compress only when the MIME type is known to be compressible.
	// For unknown MIME types, we default to storing without compression
	// to avoid wasted CPU and degraded download performance for binary/media files.
	#shouldSkipCompression(filePath: string): boolean {
		const mimeType = mime.lookup(filePath)
		if (typeof mimeType !== 'string') return true
		return compressible(mimeType) !== true
	}

	// Returns a readable stream of a zip archive of entries of one directory,
	// for a request made by `userId`
	async createZipStream(virtualPaths: string[], userId: string) {
		// Check that all paths are in the same directory
		// This is to avoid collisions in the zip archive
		// e.g:
		// /foo/file.txt
		// /bar/file.txt
		// would result in a zip archive with two files called file.txt
		const systemPaths = await Promise.all(
			virtualPaths.map((virtualPath) => this.#umbreld.files.virtualToSystemPath(virtualPath, userId)),
		)
		const directories = systemPaths.map((systemPath) => nodePath.dirname(systemPath))
		const uniqueDirectories = new Set(directories)
		if (uniqueDirectories.size > 1) throw new Error('paths must be in same directory')
		// What is asked for has to be there. What goes while the archive is made
		// is left out of it.
		await Promise.all(systemPaths.map((systemPath) => stat(systemPath)))

		// Everything is read through the directory the entries are in, held
		// open, and on down only through directories held in turn. Nothing put
		// in the way while the archive is made can lead it to another file.
		const archive = archiver('zip')

		// Entries go in one at a time, each when the one before is written, so no
		// more of a large folder is open or in memory than what is being read
		const closed = new AbortController()
		let reading: Readable | undefined
		archive.once('close', () => {
			closed.abort()
			reading?.destroy()
		})
		const append = async (source: Readable | Buffer, data: ZipEntryData) => {
			try {
				// An archive given up on takes a source without ever reading it
				closed.signal.throwIfAborted()
				archive.append(source, data)
				await once(archive, 'entry', {signal: closed.signal})
			} catch (error) {
				if (source instanceof Readable) source.destroy()
				throw error
			}
		}
		const none = Buffer.alloc(0)

		// An entry that is gone, or no longer what it was, by the time it is
		// reached is left out, as one that vanishes while a folder is read is
		const gone = (error: unknown) => {
			const changed = ['ENOENT', 'ENOTDIR', 'ELOOP', 'ENXIO', 'EINVAL']
			if (!changed.includes((error as NodeJS.ErrnoException).code ?? '')) throw error
			return undefined
		}
		const add = async (directory: HeldDirectory, systemDirectory: string, name: string, zipName: string) => {
			const path = directory.entry(name)
			const stats = await lstat(path).catch(gone)
			if (!stats) return
			if (stats.isDirectory()) {
				await using child = await directory.hold(name).catch(gone)
				if (!child) return
				await append(none, {name: `${zipName}/`, stats})
				await addContents(child, nodePath.join(systemDirectory, name), zipName)
			} else if (stats.isFile()) {
				const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
				const file = await open(path, flags).catch(gone)
				if (!file) return
				// What was opened is what goes in, and by now it may be something
				// other than the file that was there a moment ago
				const opened = await file.stat().catch(async (error) => {
					await file.close().catch(() => {})
					throw error
				})
				if (!opened.isFile()) return await file.close()
				// The file closes itself once it is read, or once the archive is
				// given up on, without the next entry waiting for that
				const source = (reading = file.createReadStream())
				// Archiver pipes a source without listening for its errors
				source.on('error', (error) => archive.destroy(error))
				const store = this.#shouldSkipCompression(zipName) ? {store: true} : {}
				await append(source, {name: zipName, stats: opened, ...store})
			} else if (stats.isSymbolicLink()) {
				// A link goes in as the link it is, relative to the directory it is in
				const link = await readlink(path).catch(gone)
				if (!link) return
				const target = nodePath.relative(systemDirectory, nodePath.resolve(systemDirectory, link))
				await append(none, {name: zipName, type: 'symlink', linkname: target, stats})
			}
		}
		const addContents = async (directory: HeldDirectory, systemPath: string, zipName: string) => {
			for await (const name of directory.names()) await add(directory, systemPath, name, `${zipName}/${name}`)
		}

		void (async () => {
			try {
				for (const [index, virtualPath] of virtualPaths.entries()) {
					const systemPath = systemPaths[index]
					const name = nodePath.basename(systemPath)
					// What was asked for goes in with what is in it where it is a
					// directory, or a link that leads to one the user may reach. One
					// that is gone by the time it is reached is left out as well.
					await using directory = await this.#umbreld.files.holdDirectory(virtualPath, userId).catch(gone)
					if (directory) {
						await addContents(directory, systemPath, name)
						continue
					}
					await using entry = await this.#umbreld.files.holdEntry(virtualPath, userId).catch(gone)
					if (entry) await add(entry.directory, nodePath.dirname(systemPath), name, name)
				}
			} catch (error) {
				// Whoever reads the archive gets the error
				return archive.destroy(error as Error)
			}
			// Nothing is held past here: finishing the archive only ends once it
			// has all been read, which may be never
			archive.finalize().catch((error) => archive.destroy(error))
		})()
		return archive
	}

	// Sends an archive to whoever asked for it. They may be gone already, and a
	// pipeline that cannot start leaves the archive as it is, still holding
	// open what it was reading.
	async send(archive: Readable, response: Writable) {
		await pipeline(archive, response).finally(() => archive.destroy())
	}

	// Photos selections may span unrelated folders. Flatten those files into
	// one archive and disambiguate repeated basenames without exposing source
	// directory structure.
	async createFlatFileZipStream(systemPaths: string[]) {
		const archive = archiver('zip')
		const usedNames = new Set<string>()
		for (const systemPath of systemPaths) {
			const status = await fse.stat(systemPath)
			if (!status.isFile()) throw new Error('photos archive entries must be files')
			const name = uniqueArchiveName(nodePath.basename(systemPath), usedNames)
			archive.file(systemPath, {name, ...(this.#shouldSkipCompression(systemPath) ? {store: true} : {})})
		}
		archive.finalize().catch((error) => archive.emit('error', error))
		return archive
	}

	// Photos selections can span folders, but every byte must remain tied to a
	// descriptor opened and authorized for this account. Each lazy source holds
	// only its own descriptor while Archiver consumes it, avoiding both path
	// reopen races and an O(selection) descriptor burst. Archiver dates a
	// stream entry when it is queued, before its file is opened, so the caller
	// supplies each file's modification time; without one the entry would be
	// dated by the download.
	//
	// A file may be another account's that shares it (`sharedBy`): it is opened
	// as theirs, and only if it is still the revision they shared.
	async createAuthorizedFlatFileZipStream(
		files: Array<{
			virtualPath: string
			modifiedMs?: number
			sharedBy?: {userId: string; expectedRevision: PublishedFileRevision}
		}>,
		userId: string,
	) {
		const archive = archiver('zip')
		const usedNames = new Set<string>()
		const sources: Readable[] = []
		for (const {virtualPath, modifiedMs, sharedBy} of files) {
			const name = uniqueArchiveName(nodePath.posix.basename(virtualPath), usedNames)
			const source = Readable.from(
				(async function* (umbreld: Umbreld) {
					const file = await umbreld.files.openFileForRead(
						virtualPath,
						sharedBy?.userId ?? userId,
						sharedBy ? {expectedRevision: sharedBy.expectedRevision} : {},
					)
					try {
						for await (const chunk of file.handle.createReadStream({autoClose: false})) yield chunk
					} finally {
						await file.handle.close().catch(() => {})
					}
				})(this.#umbreld),
			)
			sources.push(source)
			// Archiver pipes a source without listening for its errors, so a file that
			// fails to open or read would be an uncaught exception. Fail the archive
			// instead so the error reaches whoever is consuming it.
			source.on('error', (error) => archive.destroy(error))
			archive.append(source, {
				name,
				...(modifiedMs !== undefined && modifiedMs > 0 ? {date: new Date(modifiedMs)} : {}),
				...(this.#shouldSkipCompression(virtualPath) ? {store: true} : {}),
			})
		}
		// Archiver never destroys its sources, so a cancelled download would leave
		// their descriptors open until garbage collection, which kills the process
		// on Node.js 25+. Destroying a source closes its descriptor via the finally.
		archive.once('close', () => sources.forEach((source) => source.destroy()))
		archive.finalize().catch((error) => archive.emit('error', error))
		return archive
	}

	// Creates a zip archive
	// Concurrent attempts can calculate the same archive name. Reserve the
	// output with O_EXCL and retry instead of allowing one to overwrite another.
	async createZipFile(virtualPaths: string[], userId: string = OWNER_USER_ID) {
		virtualPaths = virtualPaths.map((virtualPath) => this.#umbreld.files.normalizeVirtualPath(virtualPath))

		// Convert virtual paths to system paths (authorized against the requesting account)
		const systemPaths = await Promise.all(
			virtualPaths.map((virtualPath) => this.#umbreld.files.virtualToSystemPath(virtualPath, userId)),
		)

		// Reserve a unique authorized output without following links. The initial
		// lstat-based name selection handles existing dangling symlinks; O_EXCL
		// closes the race between selecting and opening the path.
		//
		// It is made beside what goes into it, in the directory those are in,
		// held open.
		await using entry = await this.#umbreld.files.holdEntry(virtualPaths[0], userId)
		const {directory} = entry
		const baseZipPath = nodePath.join(nodePath.dirname(systemPaths[0]), this.zipName(systemPaths))
		let zipPath = ''
		let zipFile: Awaited<ReturnType<typeof open>> | undefined
		for (let attempt = 0; attempt < 100; attempt++) {
			const uniqueZipPath = await this.#umbreld.files.getUniqueName(baseZipPath, {directory})
			const authorizedZipPath = await this.#umbreld.files.authorizeWritableDestinationSystemPath(uniqueZipPath, userId)
			try {
				zipFile = await open(
					directory.entryAt(authorizedZipPath),
					constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW,
					0o600,
				)
				zipPath = authorizedZipPath
				break
			} catch (error) {
				if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw error
			}
		}
		if (!zipFile) throw new Error('[unique-name-index-exceeded]')

		let complete = false
		try {
			// Create a zip stream
			// TODO: Add progress reporting
			const zipStream = await this.createZipStream(virtualPaths, userId)
			const writeStream = zipFile.createWriteStream()
			zipFile = undefined
			await pipeline(zipStream, writeStream)
			complete = true
			await this.#umbreld.files.chownSystemPath(directory.entryAt(zipPath)).catch(() => {})
		} finally {
			await zipFile?.close().catch(() => {})
			if (!complete) await directory.remove(nodePath.basename(zipPath)).catch(() => {})
		}

		void this.#umbreld.files.fileIndex
			.reconcilePath(zipPath)
			.catch((error) => this.logger.error(`Failed to index archive '${zipPath}'`, error))

		// Return virtual path of the zip archive
		return this.#umbreld.files.systemToVirtualPath(zipPath)
	}

	// Creates an archive (alias for createZipFile)
	async archive(virtualPaths: string[], userId: string = OWNER_USER_ID) {
		return this.createZipFile(virtualPaths, userId)
	}

	// Check if the archive format is supported
	isUnarchiveable(path: string) {
		const supportedArchiveFormats = ['.tar.gz', '.tgz', '.tar.bz2', '.tar.xz', '.tar', '.zip', '.7z', '.rar'] as const
		return supportedArchiveFormats.some((format) => path.endsWith(format))
	}

	// Unarchives an archive
	async unarchive(virtualPath: string, userId: string = OWNER_USER_ID) {
		// Authorize before consulting Cloud-aware advisory operations.
		const systemPath = await this.#umbreld.files.virtualToSystemPath(virtualPath, userId)

		// Check if operation is allowed
		const allowedOperations = await this.#umbreld.files.getAllowedOperations(virtualPath, userId)
		if (!allowedOperations.includes('unarchive')) {
			await this.#umbreld.files.assertCloudMutablePath(virtualPath, userId)
			throw new Error('[operation-not-allowed]')
		}

		// The archive is extracted next to itself, so authorize the containing directory.
		await this.#umbreld.files.virtualToSystemPath(nodePath.posix.dirname(virtualPath), userId)

		// Calculate target directory, beside the archive in the folder it is in,
		// which is held open
		await using archive = await this.#umbreld.files.holdEntry(virtualPath, userId)
		const folder = archive.directory
		const {name} = this.#umbreld.files.splitExtension(systemPath)
		let targetDirectory = nodePath.join(nodePath.dirname(systemPath), name)
		targetDirectory = await this.#umbreld.files.getUniqueName(targetDirectory, {directory: folder})
		targetDirectory = await this.#umbreld.files.authorizeWritableDestinationSystemPath(targetDirectory, userId)

		// Unarchive
		// TODO: Add progress reporting
		// unar runs sandboxed as root, seeing only the archive's folder, which
		// it can read, and the target directory. As root it can read any
		// archive and write wherever the user asked, whoever owns the folders
		// on the way there, as it could before it was sandboxed. The target is
		// made here because unar can't create it in a folder it can only read.
		// The user database is what unar needs to read ZIPs.
		//
		// It is shown the folder and not the archive alone because an archive
		// can be split across several files, which unar finds beside the one it
		// is given.
		//
		// Both are what umbreld holds open, and not whatever is at their paths
		// by the time unar starts.
		await fse.mkdir(folder.entryAt(targetDirectory))
		await using target = await folder.hold(nodePath.basename(targetDirectory))
		try {
			await sandboxed('unar', ['-force-overwrite', '-no-directory', '-output-directory', targetDirectory, systemPath], {
				network: false,
				gpu: false,
				readablePaths: [folder.at(nodePath.dirname(systemPath)), '/etc/passwd'],
				writablePaths: [target.at(targetDirectory)],
				// Enough for the largest dictionaries archives are made with
				memoryLimit: 4 * GiB,
				user: 'root',
			})
		} catch (error) {
			// Nothing came out of it: leave no empty folder behind
			await fse.rmdir(folder.entryAt(targetDirectory)).catch(() => {})
			throw error
		} finally {
			// What was extracted, in full or in part, belongs to the owner of
			// the user's files, like anything else of theirs. Links are handed
			// over, never followed. This fails where mount options supply the
			// ownership, as on exFAT or a network share, which is fine there.
			const {userId, groupId} = this.#umbreld.files.fileOwner
			await sandboxed('chown', ['--recursive', '--no-dereference', `${userId}:${groupId}`, targetDirectory], {
				network: false,
				gpu: false,
				readablePaths: [],
				writablePaths: [target.at(targetDirectory)],
				user: 'root',
			}).catch(() => {})
		}
		void this.#umbreld.files.fileIndex
			.reconcilePath(targetDirectory)
			.catch((error) => this.logger.error(`Failed to index extracted archive '${targetDirectory}'`, error))

		// Return virtual path of the unarchived files
		return this.#umbreld.files.systemToVirtualPath(targetDirectory)
	}
}

function uniqueArchiveName(name: string, usedNames: Set<string>) {
	if (!usedNames.has(name)) {
		usedNames.add(name)
		return name
	}
	const extension = nodePath.extname(name)
	const stem = nodePath.basename(name, extension)
	for (let suffix = 2; ; suffix++) {
		const candidate = `${stem} (${suffix})${extension}`
		if (usedNames.has(candidate)) continue
		usedNames.add(candidate)
		return candidate
	}
}
