import {execFileSync} from 'node:child_process'
import {readFileSync} from 'node:fs'

// Where the models that read the library run (see umbrelbackground.slice in
// packages/os)
export const MODELS_CGROUP = '/sys/fs/cgroup/umbrelbackground.slice'

// What the models hold of the device's memory, in bytes, given their cgroup's
// memory.stat: what they have in use, and what a model has on a GPU that
// shares the device's memory, which is counted to it as shared memory. Both
// are in memory, not swap, and neither is in what the kernel calls available,
// so this can be added to that, or taken off what is used, without counting
// anything twice.
export function heldByModels(memoryStat: string) {
	const field = (name: string) => Number(new RegExp(`^${name} (\\d+)$`, 'm').exec(memoryStat)?.[1] ?? 0)
	return field('anon') + field('shmem')
}

// The share of what ZFS can let go of at once that is counted as free: the
// rest is left for what it reads while the models load
const ARC_COUNTED = 0.9

// How much memory the device has to spare, and whether it is short of it now.
//
// What is free: what the kernel calls available, what the models that read
// the library hold already, which is theirs to give up (they all run in
// umbrelbackground.slice, see packages/os), and what ZFS can let go of at
// once of what it keeps of files it has read (its ARC, which the kernel does
// not count as available). That is what there would be with none of them
// loaded.
//
// What ZFS can let go of at once is what of its ARC nothing holds and that
// has no changes to write (arcstats' evictable counts), over the least it
// keeps, and a tenth less again (see ARC_COUNTED). It gives up the rest slowly
// or not at all: on a device with its ARC held to 2 GB, 900 MB of the 1,900
// over the least. As the ARC shrinks, what the kernel calls available grows by
// as much, so the two together hold steady while the models load and stop.
// Counted only on a device at rest, as found room, what there was swung by
// 3 GB in as many minutes, and the models between one at a time and two.
//
// What can be found on top of that: the kernel moves what apps hold and have
// not touched in hours to swap, compressed. That is as good as free on a
// device at rest, and not on one that is short of memory for what it is
// doing, where what is moved to swap is wanted back.
//
// Which a device is shows in how much it reads back from swap. One at rest
// reads next to nothing back, however much it has there. One whose apps are
// taking turns at memory reads back all the time. And a model loaded on the
// strength of what can be found has pushed out something in use if the device
// starts to.
//
// What is left of swap says whether more can be moved there at all. What the
// models hold counts as swap left too: it is in swap already, or has put that
// much there.
//
// Pressure is the share of the last minute in which something on the device
// was held up waiting for memory, which is what being short of memory is:
// next to nothing on a healthy device, and tens of percent on one that is
// swapping to keep going. Over a minute and not the last ten seconds, which
// the kernel also gives: a moment's worth says little, and is reached while a
// model is only loading.
//
// Undefined where the kernel does not say (in development, off Linux).
export function memoryRoom(read = readOrNothing, pageBytes = pageSize()) {
	const megabytes = (text: string, pattern: RegExp, unit: number) => Number(pattern.exec(text)?.[1] ?? 0) / unit
	const memory = read('/proc/meminfo')
	if (!memory) return undefined
	const available = megabytes(memory, /^MemAvailable:\s+(\d+)/m, 1024)
	const cache = read('/proc/spl/kstat/zfs/arcstats')
	const arc = (name: string) => megabytes(cache, new RegExp(`^${name}\\s+\\d+\\s+(\\d+)`, 'm'), 1024 ** 2)
	const evictable = ['mru_evictable_data', 'mru_evictable_metadata', 'mfu_evictable_data', 'mfu_evictable_metadata']
		.map(arc)
		.reduce((sum, mb) => sum + mb, 0)
	const letGo = Math.min(Math.max(0, arc('size') - arc('c_min')), evictable) * ARC_COUNTED
	const held = heldByModels(read(`${MODELS_CGROUP}/memory.stat`)) / 1024 ** 2
	const swapped = megabytes(read(`${MODELS_CGROUP}/memory.swap.current`), /^(\d+)/, 1024 ** 2)
	return {
		freeMb: Math.round(available + held + letGo),
		swapRoomMb: Math.round(megabytes(memory, /^SwapFree:\s+(\d+)/m, 1024) + held + swapped),
		// Counted in pages since the device started
		swappedInMb: megabytes(read('/proc/vmstat'), /^pswpin (\d+)/m, 1024 ** 2 / pageBytes),
		pressure: Number(/^some .*avg60=([\d.]+)/m.exec(read('/proc/pressure/memory'))?.[1] ?? 0),
		// The same over the last ten seconds, for when a moment's worth is what
		// is wanted: just after more models were loaded than fit in what is free
		pressureNow: Number(/^some avg10=([\d.]+)/m.exec(read('/proc/pressure/memory'))?.[1] ?? 0),
	}
}

function readOrNothing(path: string) {
	try {
		return readFileSync(path, 'utf8')
	} catch {
		return ''
	}
}

// How large the kernel's pages are, which is not the same everywhere: 4 KiB
// on most devices and 16 KiB on a Raspberry Pi 5
let kernelPageBytes: number | undefined
function pageSize() {
	if (kernelPageBytes === undefined) {
		try {
			kernelPageBytes = Number(execFileSync('getconf', ['PAGESIZE'], {encoding: 'utf8'})) || 4096
		} catch {
			kernelPageBytes = 4096
		}
	}
	return kernelPageBytes
}
