// A small gate in front of the reads that covers are made from, as the
// thumbnail queue is in front of images. A screen of year cards is a dozen
// requests and a scroll through a library is a hundred, to a server that
// answers them one at a time on the worker that also resolves thumbnails. So
// only a few are out at once, and each free slot goes to the year nearest
// what is being looked at now, not to whichever card mounted first.
//
// A read whose turn comes after every card that wanted it has gone is never
// sent. That is decided here, at its turn, and not by aborting: a year asked
// for, dropped and asked for again in one breath (React's double mount in
// development) is then one read, not two.

import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'

// List calls share the socket; the points of a year are the heaviest read
// Photos has, and go one at a time
const CAPACITY = {list: 3, points: 1}
export type Lane = keyof typeof CAPACITY
// A read with no answer after this long has failed: its slot goes to the
// next, and its year tries again later. (A request lost with a dead socket
// would otherwise hold its slot, and its year, for good.)
const STALL_MS = 30_000

// What a read is turned away with when nobody wants it any more
export const DROPPED = Symbol('dropped')

export type CoverRead<T> = {
	// When in the library this read is about: the middle of its year
	at: MonthKey
	// Whether anything still wants it, asked at its turn
	wanted: () => boolean
	send: () => Promise<T>
}

type Waiting = {at: MonthKey; order: number; wanted: () => boolean; start: () => void; drop: () => void}

// Where in time the viewport's middle is: the views say (see watchCoverFocus).
// Read each time a slot is handed out, so scrolling reorders what waits with
// no render and no message.
let focus: (() => MonthKey | undefined) | undefined

// The view on screen tells the queue what it is looking at. Returns the undo.
export function watchCoverFocus(read: () => MonthKey | undefined) {
	focus = read
	return () => {
		if (focus === read) focus = undefined
	}
}

export class CoverQueue {
	#capacity: Record<Lane, number>
	#waiting: Record<Lane, Set<Waiting>> = {list: new Set(), points: new Set()}
	#inFlight: Record<Lane, number> = {list: 0, points: 0}
	#stallMs: number
	#scheduled = false
	#order = 0

	constructor({stallMs = STALL_MS, ...capacity}: Partial<Record<Lane, number>> & {stallMs?: number} = {}) {
		this.#capacity = {...CAPACITY, ...capacity}
		this.#stallMs = stallMs
	}

	// Resolves with what the read brought, rejects with what it failed with,
	// or with DROPPED when its turn came and nothing wanted it
	run<T>(lane: Lane, {at, wanted, send}: CoverRead<T>): Promise<T> {
		return new Promise<T>((resolve, reject) => {
			let timer: ReturnType<typeof setTimeout> | undefined
			let finished = false
			// Frees the slot once, whichever of the answer and the stall comes first
			const finish = (settle: () => void) => {
				if (finished) return
				finished = true
				clearTimeout(timer)
				this.#inFlight[lane]--
				settle()
				this.#dispatch()
			}
			this.#waiting[lane].add({
				at,
				order: this.#order++,
				wanted,
				drop: () => reject(DROPPED),
				start: () => {
					this.#inFlight[lane]++
					timer = setTimeout(() => finish(() => reject(new Error('Cover read stalled'))), this.#stallMs)
					let sent: Promise<T>
					try {
						sent = send()
					} catch (error) {
						sent = Promise.reject(error)
					}
					sent.then(
						(value) => finish(() => resolve(value)),
						(error) => finish(() => reject(error)),
					)
				},
			})
			// Cards mount a screenful in one turn, and development mounts each
			// twice. Waiting for the microtask lets all of them enter (and the
			// ones that left again leave) before the first slots are chosen.
			this.#schedule()
		})
	}

	get idle() {
		return (
			this.#waiting.list.size + this.#waiting.points.size === 0 && this.#inFlight.list + this.#inFlight.points === 0
		)
	}

	#schedule() {
		if (this.#scheduled) return
		this.#scheduled = true
		queueMicrotask(() => {
			this.#scheduled = false
			this.#dispatch()
		})
	}

	#dispatch() {
		const middle = focus?.()
		// (with nothing to go by, every read is as near as every other)
		const distance = (read: Waiting) => (middle === undefined ? 0 : Math.abs(read.at - middle))
		for (const lane of ['list', 'points'] as const) {
			const waiting = this.#waiting[lane]
			while (this.#inFlight[lane] < this.#capacity[lane] && waiting.size > 0) {
				// Nearest what is being looked at first; between two as near, in
				// the order they asked
				let best: Waiting | undefined
				for (const read of waiting) {
					if (
						!best ||
						distance(read) < distance(best) ||
						(distance(read) === distance(best) && read.order < best.order)
					)
						best = read
				}
				waiting.delete(best!)
				if (best!.wanted()) best!.start()
				else best!.drop()
			}
		}
	}
}
