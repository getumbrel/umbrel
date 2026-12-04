import {appendFile, mkdir, mkdtemp, realpath, rename, rm, stat, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import nodePath from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import Files from './files.ts'

import type Umbreld from '../../index.ts'
import type {PublishedFileRevision} from './file-index-enrichment.ts'

// Reading a file only while it is still the revision someone knows it as: how
// Photos reads what one account shares with another, so that whatever is put
// at its path afterwards is never read as what was shared.
let dataDirectory: string
let files: Files
const path = '/Home/Photos/shared.jpg'
const systemPath = () => `${dataDirectory}/home/Photos/shared.jpg`

async function revisionOf(file: string): Promise<PublishedFileRevision> {
	const stats = await stat(file, {bigint: true})
	return {
		inode: stats.ino.toString(),
		size: Number(stats.size),
		modifiedNs: stats.mtimeNs.toString(),
		ctimeNs: stats.ctimeNs.toString(),
	}
}

async function read(expectedRevision?: PublishedFileRevision) {
	const file = await files.openFileForRead(path, '0', expectedRevision ? {expectedRevision} : {})
	try {
		return (await file.handle.readFile()).toString()
	} finally {
		await file.handle.close()
	}
}

beforeEach(async () => {
	dataDirectory = await realpath(await mkdtemp(nodePath.join(tmpdir(), 'files-read-revision-')))
	await mkdir(`${dataDirectory}/home/Photos`, {recursive: true})
	await writeFile(systemPath(), 'what was shared')
	const logger = {log: vi.fn(), error: vi.fn(), verbose: vi.fn()}
	files = new Files({
		dataDirectory,
		logger: {createChildLogger: () => logger},
		eventBus: {emit: vi.fn()},
	} as unknown as Umbreld)
})

afterEach(async () => {
	vi.restoreAllMocks()
	await rm(dataDirectory, {recursive: true, force: true})
})

test('a file is read while it is the revision that is expected', async () => {
	await expect(read(await revisionOf(systemPath()))).resolves.toBe('what was shared')
	// … and with nothing expected of it, as it always was
	await expect(read()).resolves.toBe('what was shared')
})

test('a file changed where it is is not read as the revision it was', async () => {
	const revision = await revisionOf(systemPath())
	await appendFile(systemPath(), ', and more')
	await expect(read(revision)).rejects.toThrow('[revision-mismatch]')
	// Whoever asks without expecting a revision still reads what is there
	await expect(read()).resolves.toBe('what was shared, and more')
})

test('another file put at its path is not read as the one that was there', async () => {
	const revision = await revisionOf(systemPath())
	// Saved over, the way an editor does: a new file takes the name
	const replacement = `${dataDirectory}/home/Photos/.shared.jpg.new`
	await writeFile(replacement, 'what was shared')
	await rename(replacement, systemPath())
	// The same bytes, at the same path, and still not the file that was indexed
	await expect(read(revision)).rejects.toThrow('[revision-mismatch]')
})

test('a file opened before it was replaced keeps reading what it was', async () => {
	const file = await files.openFileForRead(path, '0', {expectedRevision: await revisionOf(systemPath())})
	try {
		const replacement = `${dataDirectory}/home/Photos/.shared.jpg.new`
		await writeFile(replacement, 'something else entirely')
		await rename(replacement, systemPath())
		// The revision was checked on the file that was opened, which is the one read
		expect((await file.handle.readFile()).toString()).toBe('what was shared')
	} finally {
		await file.handle.close()
	}
})
