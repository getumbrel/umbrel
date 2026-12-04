import {mkdir, mkdtemp, realpath, rename, rm, symlink, writeFile} from 'node:fs/promises'
import {tmpdir} from 'node:os'
import nodePath from 'node:path'

import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import Files from './files.ts'

import type Umbreld from '../../index.ts'

// What a member reaches through a share once the folder that was shared is no
// longer what is at its path. A device only gets here for a moment: umbreld
// stops sharing a folder as soon as it notices that it went. So this is
// checked here, where nothing notices.
let dataDirectory: string
let files: Files
const home = () => `${dataDirectory}/home`

beforeEach(async () => {
	dataDirectory = await realpath(await mkdtemp(nodePath.join(tmpdir(), 'files-shared-folder-')))
	await mkdir(`${home()}/on/the/way/shared`, {recursive: true})
	await mkdir(`${home()}/private`)
	await writeFile(`${home()}/on/the/way/shared/shared.txt`, 'shared')
	await writeFile(`${home()}/private/private.txt`, 'private')
	const logger = {log: vi.fn(), error: vi.fn(), verbose: vi.fn()}
	files = new Files({
		dataDirectory,
		logger: {createChildLogger: () => logger},
		eventBus: {emit: vi.fn()},
	} as unknown as Umbreld)
	const share = {path: '/Home/on/the/way/shared', sharedWith: ['member']}
	vi.spyOn(files.memberShares, 'shareGrantFor').mockImplementation(async (path) =>
		path === share.path || path.startsWith(`${share.path}/`) ? share : undefined,
	)
})

afterEach(async () => {
	vi.restoreAllMocks()
	await rm(dataDirectory, {recursive: true, force: true})
})

// Everything a request starts with gets nowhere
const refused = async () => {
	const shared = '/Home/on/the/way/shared'
	for (const name of ['shared.txt', 'private.txt', 'new']) {
		await expect(files.virtualToSystemPath(`${shared}/${name}`, 'member')).rejects.toThrow('[forbidden]')
		await expect(files.holdEntry(`${shared}/${name}`, 'member')).rejects.toThrow('[forbidden]')
		await expect(files.openFileForRead(`${shared}/${name}`, 'member', {followLinks: true})).rejects.toThrow(
			'[forbidden]',
		)
	}
	await expect(files.virtualToSystemPath(shared, 'member')).rejects.toThrow('[forbidden]')
	await expect(files.holdDirectory(shared, 'member')).rejects.toThrow('[forbidden]')
	await expect(files.holdDirectoryMaking(`${home()}/on/the/way/shared/new/deeper`, 'member')).rejects.toThrow()
}

test('a member reaches the folder that was shared with them', async () => {
	await expect(files.virtualToSystemPath('/Home/on/the/way/shared/shared.txt', 'member')).resolves.toBe(
		`${home()}/on/the/way/shared/shared.txt`,
	)
	const file = await files.openFileForRead('/Home/on/the/way/shared/shared.txt', 'member')
	await file.handle.close()
	// The folder itself is an entry of the one it is in, which they do not reach otherwise
	await using entry = await files.holdEntry('/Home/on/the/way/shared', 'member')
	expect(entry.name).toBe('shared')
	// It is a folder, and nothing at its name is ever read as a file
	await expect(files.openFileForRead('/Home/on/the/way/shared', 'member', {followLinks: true})).rejects.toThrow(
		'[not-a-file]',
	)
	await expect(files.virtualToSystemPath('/Home/on/the/way', 'member')).rejects.toThrow('[forbidden]')
})

test('a link in the folder that leads out of it is refused whatever is asked of it, and one that leads nowhere is not', async () => {
	// Leading nowhere outside, as an app's link to a path in its own container does
	await symlink('/nowhere/on/this/device', `${home()}/on/the/way/shared/gone-out`)
	await symlink('../../../../nowhere', `${home()}/on/the/way/shared/gone-up`)
	for (const name of ['gone-out', 'gone-up']) {
		const path = `/Home/on/the/way/shared/${name}`
		// As a name it is an entry like any other, to rename, trash or delete
		await expect(files.virtualToSystemPath(path, 'member')).resolves.toBe(`${home()}/on/the/way/shared/${name}`)
		await using entry = await files.holdEntry(path, 'member')
		expect(entry.name).toBe(name)
		// It is never followed, and there is nothing below it
		await expect(files.holdDirectory(path, 'member')).rejects.toThrow('[escapes-base]')
		await expect(files.openFileForRead(path, 'member', {followLinks: true})).rejects.toThrow('[escapes-base]')
		await expect(files.virtualToSystemPath(`${path}/below/it`, 'member')).rejects.toThrow('[escapes-base]')
	}
	// Leaving and coming back in leads to something, and is refused like one that stays out
	await symlink('../shared/shared.txt', `${home()}/on/the/way/shared/out-and-back`)
	await expect(files.virtualToSystemPath('/Home/on/the/way/shared/out-and-back', 'member')).rejects.toThrow(
		'[escapes-base]',
	)
	const shared = `${home()}/on/the/way/shared`
	await symlink(`${home()}/private/private.txt`, `${shared}/out.txt`)
	await symlink('../../../../private', `${shared}/up-and-out`)
	await symlink('shared.txt', `${shared}/in.txt`)
	await symlink('nothing', `${shared}/nowhere`)
	await symlink('circle', `${shared}/circle`)
	for (const name of ['out.txt', 'up-and-out']) {
		const path = `/Home/on/the/way/shared/${name}`
		await expect(files.virtualToSystemPath(path, 'member')).rejects.toThrow('[escapes-base]')
		await expect(files.holdEntry(path, 'member')).rejects.toThrow('[escapes-base]')
		await expect(files.holdEntry(path, 'member', {followEntry: true})).rejects.toThrow('[escapes-base]')
		await expect(files.holdDirectory(path, 'member')).rejects.toThrow('[escapes-base]')
	}
	for (const name of ['in.txt', 'nowhere', 'circle']) {
		const path = `/Home/on/the/way/shared/${name}`
		await expect(files.virtualToSystemPath(path, 'member')).resolves.toBe(`${shared}/${name}`)
		await using entry = await files.holdEntry(path, 'member')
		expect(entry.name).toBe(name)
	}
})

test('a link that goes up from where another link leads is followed as the kernel follows it', async () => {
	// `a` leads to the owner's private folder, so `up` leads to the folder that
	// is in: all of Home. Read as text, `a/..` is the shared folder itself,
	// where a folder named like one in Home waits.
	const shared = `${home()}/on/the/way/shared`
	await symlink(`${home()}/private`, `${shared}/a`)
	await symlink('a/..', `${shared}/up`)
	await mkdir(`${shared}/private`)
	await expect(realpath(`${shared}/up/private/private.txt`)).resolves.toBe(`${home()}/private/private.txt`)
	for (const path of ['up', 'up/private', 'up/private/private.txt', 'up/new']) {
		await expect(files.virtualToSystemPath(`/Home/on/the/way/shared/${path}`, 'member')).rejects.toThrow(
			'[escapes-base]',
		)
		await expect(files.holdEntry(`/Home/on/the/way/shared/${path}`, 'member')).rejects.toThrow('[escapes-base]')
	}
})

test('a member reaches nothing of a file put where the folder was', async () => {
	await rename(`${home()}/on/the/way/shared`, `${home()}/on/the/way/moved`)
	await writeFile(`${home()}/on/the/way/shared`, 'private')
	await refused()
	await expect(files.holdEntry('/Home/on/the/way/shared', 'member')).rejects.toThrow('[forbidden]')
	await expect(files.openFileForRead('/Home/on/the/way/shared', 'member', {followLinks: true})).rejects.toThrow(
		'[forbidden]',
	)
})

test('a member reaches nothing once the folder is gone, and nothing is made in its place', async () => {
	await rename(`${home()}/on/the/way/shared`, `${home()}/on/the/way/moved`)
	await refused()
	await expect(realpath(`${home()}/on/the/way/shared`)).rejects.toThrow()
})

test('a member reaches nothing through a link put at the name of the folder', async () => {
	await rename(`${home()}/on/the/way/shared`, `${home()}/on/the/way/moved`)
	await symlink(`${home()}/private`, `${home()}/on/the/way/shared`)
	await refused()
})

test('a member reaches nothing through a link put on the way to the folder', async () => {
	// The same names lead to another of the owner's folders
	await mkdir(`${home()}/elsewhere/way/shared`, {recursive: true})
	await writeFile(`${home()}/elsewhere/way/shared/private.txt`, 'private')
	await rename(`${home()}/on`, `${home()}/on-moved`)
	await symlink('elsewhere', `${home()}/on`)
	await refused()
})
