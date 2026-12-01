import {open} from 'node:fs/promises'
import nodePath from 'node:path'

import {holdDirectory, holdDirectoryMaking} from '../utilities/held-directory.ts'

// The methods of the Files module that hold directories and files open, for a
// unit test's stand-in for that module. The stand-in maps virtual paths to
// system paths under `root`, which is all a request may reach.
export function heldFiles(root: () => string, virtualToSystemPath: (virtualPath: string, userId: string) => unknown) {
	// A system path as it is followed down from the root
	const below = async (virtualPath: string, userId: string) => {
		const systemPath = (await virtualToSystemPath(virtualPath, userId)) as string
		return {systemPath, path: nodePath.relative(root(), systemPath)}
	}
	return {
		holdDirectory: async (virtualPath: string, userId: string) => {
			const {path} = await below(virtualPath, userId)
			await using top = await holdDirectory(root())
			return await top.descend(path)
		},
		holdDirectoryMaking: (systemPath: string) =>
			holdDirectoryMaking(systemPath, async (existing) => {
				await using top = await holdDirectory(root())
				return await top.descend(nodePath.relative(root(), existing))
			}),
		holdEntry: async (virtualPath: string, userId: string) => {
			const {systemPath, path} = await below(virtualPath, userId)
			await using top = await holdDirectory(path === '' ? nodePath.dirname(root()) : root())
			const entry = await top.descendToEntry(path === '' ? nodePath.basename(root()) : path)
			return {...entry, systemPath, isRoot: path === '', [Symbol.asyncDispose]: () => entry.directory.close()}
		},
		openFileForRead: async (virtualPath: string, userId: string) => {
			const systemPath = (await virtualToSystemPath(virtualPath, userId)) as string
			const handle = await open(systemPath, 'r')
			const stats = await handle.stat({bigint: true})
			return {handle, stats, virtualPath, systemPath, name: nodePath.basename(systemPath)}
		},
	}
}
