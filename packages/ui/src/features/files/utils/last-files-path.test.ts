// @vitest-environment jsdom
import {afterEach, expect, test} from 'vitest'

import {
	forgetLastFilesPath,
	getFilesEntryPath,
	getLastFilesPath,
	isUnreachablePathError,
	setLastFilesPath,
} from './last-files-path'

afterEach(() => sessionStorage.clear())

test('a folder that cannot be listed is forgotten, so Files reopens at home', () => {
	setLastFilesPath('0', '/files/NoSuchFolder')
	forgetLastFilesPath('0', '/files/NoSuchFolder')
	expect(getLastFilesPath('0')).toBeNull()
	expect(getFilesEntryPath({userId: '0', homePath: '/Home'})).toBe('/files/Home')
})

test('only the failed path is forgotten, not one visited since', () => {
	setLastFilesPath('0', '/files/Home/Documents')
	forgetLastFilesPath('0', '/files/NoSuchFolder')
	expect(getLastFilesPath('0')).toBe('/files/Home/Documents')
})

test('missing, invalid and forbidden folders are unreachable; a dropped share is not', () => {
	expect(isUnreachablePathError(new Error("[invalid-base] Path '/NoSuchFolder' is not in a base directory"))).toBe(true)
	expect(isUnreachablePathError(new Error('[does-not-exist] /Home/Gone'))).toBe(true)
	expect(isUnreachablePathError(new Error("ENOENT: no such file or directory, scandir '/x'"))).toBe(true)
	expect(isUnreachablePathError(new Error('[forbidden]'))).toBe(true)
	expect(isUnreachablePathError(new Error('[network-share-disconnected]'))).toBe(false)
	expect(isUnreachablePathError(new Error('EIO: i/o error'))).toBe(false)
	expect(isUnreachablePathError(undefined)).toBe(false)
})
