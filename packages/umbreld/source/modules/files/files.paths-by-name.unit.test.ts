import {readdir, readFile} from 'node:fs/promises'
import nodePath from 'node:path'

import {expect, test} from 'vitest'

// virtualToSystemPath() returns a path, which is only a name: whoever can write
// to a folder on the way can make it lead elsewhere before it is used. A
// request reads and writes through holdDirectory(), holdEntry() or
// openFileForRead() instead, which hold what they reach.
//
// These are the uses there are, most of them for a name to tell the index or
// an event. Where this fails for a new one, hold what it reads or writes. If
// all it needs is the name, count it here.
const uses = {
	'apps/app.ts': 4,
	'apps/apps.ts': 1,
	'backups/backups.ts': 1,
	'files/api.ts': 2,
	'files/archive.ts': 4,
	'files/favorites.ts': 1,
	'files/files.ts': 21,
	'files/member-shares.ts': 2,
	'files/routes.ts': 2,
	'files/samba.ts': 3,
	'files/thumbnails.ts': 2,
	'files/watcher.ts': 1,
	'machines/machines.ts': 4,
	'mcp/mcp.ts': 5,
	'photos/photos.ts': 5,
	'search/search.ts': 1,
}

test('nothing new takes a path by name from virtualToSystemPath()', async () => {
	const modules = nodePath.resolve(import.meta.dirname, '..')
	const found: Record<string, number> = {}
	for (const file of await readdir(modules, {recursive: true})) {
		if (!file.endsWith('.ts') || /test|fixture/.test(file)) continue
		const count = (await readFile(nodePath.join(modules, file), 'utf8')).split('.virtualToSystemPath(').length - 1
		if (count > 0) found[file] = count
	}
	expect(found).toEqual(uses)
})
