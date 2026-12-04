import {expect, test} from 'vitest'

import {memoryRoom} from './memory-room.ts'

const kernel = (files: Record<string, string>) => (path: string) => files[path] ?? ''

test('counts what was read back from swap by the size of the pages it is counted in', () => {
	const files = {
		'/proc/meminfo': 'MemAvailable:    1024 kB\nSwapFree:        2048 kB\n',
		'/proc/vmstat': 'pswpin 6400\n',
	}
	// The same count is four times as much on a Raspberry Pi 5, whose pages are 16 KiB
	expect(memoryRoom(kernel(files), 4096)?.swappedInMb).toBe(25)
	expect(memoryRoom(kernel(files), 16384)?.swappedInMb).toBe(100)
})

test('counts what ZFS can let go of at once of its file cache as free, and no more', () => {
	const mb = 1024 ** 2
	const arcstats = (counts: Record<string, number>) =>
		Object.entries(counts)
			.map(([name, megabytes]) => `${name}                            4    ${megabytes * mb}`)
			.join('\n')
	const meminfo = 'MemAvailable:    1024000 kB\nSwapFree:        0 kB\n'
	const freeMb = (counts: Record<string, number>) =>
		memoryRoom(kernel({'/proc/meminfo': meminfo, '/proc/spl/kstat/zfs/arcstats': arcstats(counts)}))?.freeMb

	// Without ZFS, what the kernel calls available
	expect(memoryRoom(kernel({'/proc/meminfo': meminfo}))?.freeMb).toBe(1000)
	// What nothing holds, where that is less than what is over the least ZFS
	// keeps (as on an Intel N300 with its ARC held to 2 GB), less a tenth
	const evictable = {
		mru_evictable_data: 66,
		mru_evictable_metadata: 2,
		mfu_evictable_data: 610,
		mfu_evictable_metadata: 222,
	}
	expect(freeMb({size: 2172, c_min: 258, ...evictable})).toBe(1000 + 810)
	// What is over the least, where nothing holds more than that
	expect(freeMb({size: 1158, c_min: 258, ...evictable})).toBe(1000 + 810)
	expect(freeMb({size: 758, c_min: 258, ...evictable})).toBe(1000 + 450)
	expect(freeMb({size: 200, c_min: 258, ...evictable})).toBe(1000)
})
