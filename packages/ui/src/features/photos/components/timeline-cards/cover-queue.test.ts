import {afterEach, describe, expect, test, vi} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'

import {CoverQueue, DROPPED, watchCoverFocus} from './cover-queue'

const flush = () => new Promise<void>((resolve) => setTimeout(resolve))
const year = (value: number) => monthKeyFor(value, 7)

// Reads that answer when told to, and say when they were sent
function reads() {
	const sent: string[] = []
	const answers = new Map<string, (value?: unknown) => void>()
	const failures = new Map<string, (error: unknown) => void>()
	return {
		sent,
		answer: (name: string, value?: unknown) => answers.get(name)!(value),
		fail: (name: string, error: unknown) => failures.get(name)!(error),
		read: (name: string, at: number, wanted: () => boolean = () => true) => ({
			at,
			wanted,
			send: () => {
				sent.push(name)
				return new Promise((resolve, reject) => {
					answers.set(name, resolve)
					failures.set(name, reject)
				})
			},
		}),
	}
}

let stopWatching = () => {}
afterEach(() => {
	stopWatching()
	vi.useRealTimers()
})

describe('CoverQueue', () => {
	test('has at most three list calls and one points fetch out at a time', async () => {
		const queue = new CoverQueue()
		const {sent, answer, read} = reads()
		for (const name of ['a', 'b', 'c', 'd', 'e']) void queue.run('list', read(name, year(2024)))
		for (const name of ['p', 'q']) void queue.run('points', read(name, year(2024)))
		await flush()
		expect(sent).toEqual(['a', 'b', 'c', 'p'])

		answer('b')
		await flush()
		expect(sent).toEqual(['a', 'b', 'c', 'p', 'd'])
		answer('p')
		await flush()
		expect(sent).toEqual(['a', 'b', 'c', 'p', 'd', 'q'])
	})

	test('gives a free slot to the year nearest what is being looked at, whatever order they asked in', async () => {
		const queue = new CoverQueue({list: 1})
		const {sent, answer, read} = reads()
		let looking = year(2019)
		stopWatching = watchCoverFocus(() => looking)
		for (const value of [2026, 2025, 2021, 2019, 2018]) void queue.run('list', read(String(value), year(value)))
		await flush()
		expect(sent).toEqual(['2019'])

		answer('2019')
		await flush()
		expect(sent).toEqual(['2019', '2018'])

		// The view has scrolled since: what waits is reordered at the next slot
		looking = monthKeyFor(2026, 11)
		answer('2018')
		await flush()
		answer('2026')
		await flush()
		expect(sent).toEqual(['2019', '2018', '2026', '2025'])
	})

	test('goes in the order asked with nothing to go by, and between two years as near', async () => {
		const queue = new CoverQueue({list: 1})
		const {sent, answer, read} = reads()
		for (const name of ['first', 'second', 'third']) void queue.run('list', read(name, year(2024)))
		await flush()
		answer('first')
		await flush()
		answer('second')
		await flush()
		expect(sent).toEqual(['first', 'second', 'third'])

		stopWatching = watchCoverFocus(() => year(2020))
		for (const [name, at] of [
			['after', 2021],
			['before', 2019],
		] as const)
			void queue.run('list', read(name, year(at)))
		answer('third')
		await flush()
		expect(sent.at(-1)).toBe('after')
	})

	test('never sends a read whose turn comes when nothing wants it, and says so', async () => {
		const queue = new CoverQueue({list: 1})
		const {sent, answer, read} = reads()
		let wanted = true
		void queue.run('list', read('first', year(2024)))
		const dropped = queue
			.run(
				'list',
				read('gone', year(2024), () => wanted),
			)
			.catch((error) => error)
		const kept = queue.run('list', read('kept', year(2024)))
		await flush()
		wanted = false
		answer('first')
		expect(await dropped).toBe(DROPPED)
		expect(sent).toEqual(['first', 'kept'])
		answer('kept', 'covers')
		expect(await kept).toBe('covers')
	})

	test('sends one read for a year asked for, let go and asked for again in one breath', async () => {
		// React's double mount in development: mounted, unmounted, mounted
		const queue = new CoverQueue()
		const {sent, read} = reads()
		let cards = 1
		void queue.run(
			'list',
			read('year', year(2024), () => cards > 0),
		)
		cards = 0
		cards = 1
		await flush()
		expect(sent).toEqual(['year'])
	})

	test('hands back what a read brought, or what it failed with, and frees its slot either way', async () => {
		const queue = new CoverQueue({list: 1})
		const {sent, answer, fail, read} = reads()
		const first = queue.run('list', read('first', year(2024)))
		const second = queue.run('list', read('second', year(2024))).catch((error) => error)
		const third = queue
			.run('list', {
				at: year(2024),
				wanted: () => true,
				send: () => {
					throw new Error('could not be sent')
				},
			})
			.catch((error) => error)
		const fourth = queue.run('list', read('fourth', year(2024)))
		await flush()
		answer('first', 1)
		expect(await first).toBe(1)
		fail('second', new Error('refused'))
		expect(String(await second)).toContain('refused')
		expect(String(await third)).toContain('could not be sent')
		await flush()
		expect(sent).toEqual(['first', 'second', 'fourth'])
		answer('fourth', 4)
		expect(await fourth).toBe(4)
		expect(queue.idle).toBe(true)
	})

	test('gives up on a read with no answer, so a lost request does not hold its slot for good', async () => {
		vi.useFakeTimers()
		const queue = new CoverQueue({list: 1, stallMs: 30_000})
		const {sent, answer, read} = reads()
		const lost = queue.run('list', read('lost', year(2024))).catch((error) => error)
		void queue.run('list', read('next', year(2024)))
		await vi.advanceTimersByTimeAsync(29_999)
		expect(sent).toEqual(['lost'])
		await vi.advanceTimersByTimeAsync(1)
		expect(String(await lost)).toContain('stalled')
		expect(sent).toEqual(['lost', 'next'])
		// Its answer, should it come after all, frees nothing twice
		answer('lost')
		await vi.advanceTimersByTimeAsync(0)
		void queue.run('list', read('after', year(2024)))
		await vi.advanceTimersByTimeAsync(0)
		expect(sent).toEqual(['lost', 'next'])
	})
})
