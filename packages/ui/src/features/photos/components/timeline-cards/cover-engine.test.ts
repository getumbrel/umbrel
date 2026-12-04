import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {monthKeyFor, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {moveActivity} from '@/features/photos/hooks/move-activity'
import type {Item, ItemFilter, ItemsPage} from '@/features/photos/hooks/use-items'

import {calendarOf} from './calendar'
import {CoverEngine, type CoverSources} from './cover-engine'
import {notifyCoverChange} from './cover-events'
import {placeKey, type Located} from './places'

// ── A library, and a server for it ─────────────────────────────────────────

const HOME: [number, number] = [37.77, -122.42]
const KYOTO: [number, number] = [35.01, 135.77]
const atlas = (lat: number): Located => (lat > 36 ? {iso2: 'US', region: 'California'} : {iso2: 'JP', region: 'Kyoto'})

type Photo = Item & {at?: [number, number]}
let serial = 0
// `count` photos a phone took on one day, a minute apart
const outing = (year: number, month: number, date: number, count: number, overrides: Partial<Photo> = {}): Photo[] =>
	Array.from({length: count}, (_, index) => ({
		id: `${year}-${String(month).padStart(2, '0')}-${String(date).padStart(2, '0')}-${String(index).padStart(3, '0')}-${serial++}`,
		kind: 'photo' as const,
		takenAt: Date.UTC(year, month - 1, date, 10) + index * 60_000,
		takenAtOffsetMinutes: 0,
		width: 4032,
		height: 3024,
		tint: 0x6a7a5a + index,
		isFavorite: false,
		at: HOME,
		...overrides,
	}))

// A photo as a list hands it over: without its place, which only the map knows
const listed = (photo: Photo): Item => {
	const item = {...photo}
	delete item.at
	return item
}

type Call = {
	kind: 'favourites' | 'videos' | 'points' | 'windows' | 'month' | 'verify'
	year: number
	filter: ItemFilter
}

function server(photos: Photo[]) {
	const calls: Call[] = []
	const state = {
		photos,
		// Set to have the map refuse, or a list call fail
		pointsFail: false,
		listFail: (() => false) as (call: Call) => boolean,
		// Answers are held back while this is set, and let go by `release`
		hold: false,
		held: [] as Array<() => void>,
	}
	const matching = (filter: ItemFilter) =>
		state.photos
			.filter(
				(photo) =>
					(!filter.dates || filter.dates.some(({from, to}) => photo.takenAt >= from && photo.takenAt < to)) &&
					(filter.favorite === undefined || photo.isFavorite === filter.favorite) &&
					(filter.kind === undefined || photo.kind === filter.kind),
			)
			.sort((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? -1 : 1))
	const kindOf = (filter: ItemFilter, limit: number): Call['kind'] =>
		filter.favorite
			? 'favourites'
			: filter.kind === 'video'
				? 'videos'
				: limit === 120
					? 'month'
					: filter.dates!.every(({from, to}) => to - from === 1)
						? 'verify'
						: 'windows'
	const answered = async () => {
		if (state.hold) await new Promise<void>((resolve) => state.held.push(resolve))
	}
	const sources: CoverSources = {
		list: async ({filter, limit, cursor}) => {
			const call: Call = {kind: kindOf(filter, limit), year: new Date(filter.dates![0]!.from).getUTCFullYear(), filter}
			calls.push(call)
			await answered()
			if (state.listFail(call)) throw new Error('refused')
			const all = matching(filter)
			const from = cursor === undefined ? 0 : Number(cursor)
			const items = all.slice(from, from + limit).map(listed)
			const page: ItemsPage = {items, nextCursor: from + limit < all.length ? String(from + limit) : undefined}
			return cursor === undefined ? {...page, total: all.length} : page
		},
		points: async (filter) => {
			calls.push({kind: 'points', year: new Date(filter.dates![0]!.from).getUTCFullYear(), filter})
			await answered()
			if (state.pointsFail) throw new Error('Unable to load map points (500)')
			const located = matching(filter).filter((photo) => photo.at)
			return {
				count: located.length,
				lat: located.map((photo) => photo.at![0]),
				lng: located.map((photo) => photo.at![1]),
				takenAt: located.map((photo) => photo.takenAt),
				id: (index) => located[index]!.id,
			}
		},
		locate: async () => (lat) => atlas(lat),
	}
	const summary = () => {
		const months = new Map<MonthKey, number>()
		for (const photo of state.photos) {
			const date = new Date(photo.takenAt)
			const key = monthKeyFor(date.getUTCFullYear(), date.getUTCMonth() + 1)
			months.set(key, (months.get(key) ?? 0) + 1)
		}
		return {
			calendar: calendarOf(
				[...months].map(([key, count]) => ({year: Math.floor(key / 12), month: (key % 12) + 1, count})),
			),
			favorites: state.photos.filter((photo) => photo.isFavorite).length,
		}
	}
	return {
		sources,
		calls,
		state,
		summary,
		// What was asked since the last look, by kind, for a year
		asked: (year?: number) =>
			calls.splice(0).flatMap((call) => (year === undefined || call.year === year ? [call.kind] : [])),
		release: () => {
			state.hold = false
			for (const resolve of state.held.splice(0)) resolve()
		},
	}
}

function memory() {
	const kept = new Map<string, string>()
	return {
		kept,
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	}
}

// Everything that is in flight lands, without the clock moving
const landed = async () => {
	for (let turn = 0; turn < 12; turn++) await vi.advanceTimersByTimeAsync(0)
}

const april = monthKeyFor(2024, 4)
const june = monthKeyFor(2024, 6)
const october = monthKeyFor(2024, 10)
const december = monthKeyFor(2024, 12)

// 2024 as a phone took it: a trip to Japan in April, a small June, a busy
// October day at home, Christmas; and one large December of 2023
const library = () => [
	...outing(2024, 4, 3, 90, {at: KYOTO}),
	...outing(2024, 4, 20, 10),
	...outing(2024, 6, 9, 12),
	...outing(2024, 10, 5, 70),
	...outing(2024, 12, 25, 30),
	...outing(2024, 12, 2, 4),
	...outing(2023, 12, 24, 80),
	...outing(2023, 3, 2, 9),
]

const engines: CoverEngine[] = []
function engineFor(lib: ReturnType<typeof server>, options: ConstructorParameters<typeof CoverEngine>[1] = {}) {
	const engine = new CoverEngine(lib.sources, {userId: 'mayank', ...options})
	const {calendar, favorites} = lib.summary()
	engine.setCalendar(calendar, favorites)
	engines.push(engine)
	return engine
}
// The summary as the app would hand it over after a change
const summarised = (engine: CoverEngine, lib: ReturnType<typeof server>) => {
	const {calendar, favorites} = lib.summary()
	engine.setCalendar(calendar, favorites)
}

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))
	serial = 0
})
afterEach(() => {
	for (const engine of engines.splice(0)) engine.dispose()
	while (moveActivity.isRunning()) moveActivity.end()
	vi.useRealTimers()
})

describe('what a year costs to read', () => {
	it('is four requests for a year a phone took, however many months it has', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		expect(lib.asked().sort()).toEqual(['favourites', 'points', 'videos', 'windows'])
		const year = engine.read(2024)
		expect(year.settled).toBe(true)
		expect([...year.picks.keys()].sort()).toEqual([april, june, october, december])
		expect(year.covers).toHaveLength(3)
	})

	it('is three when every month has a favourite: nothing more is asked for any of them', async () => {
		const photos = library()
		for (const key of [
			[4, 3],
			[6, 9],
			[10, 5],
			[12, 25],
		] as const) {
			photos.find((photo) =>
				photo.id.startsWith(`2024-${String(key[0]).padStart(2, '0')}-${String(key[1]).padStart(2, '0')}`),
			)!.isFavorite = true
		}
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		expect(lib.asked().sort()).toEqual(['favourites', 'points', 'videos'])
		const year = engine.read(2024)
		expect(year.settled).toBe(true)
		expect([...year.picks.values()].every(({cover}) => cover.isFavorite)).toBe(true)
		expect(year.covers).toHaveLength(3)
	})

	it('is still four for a year the map knows nothing of, while its months are small', async () => {
		const lib = server([
			...outing(2019, 2, 3, 20, {at: undefined}),
			...outing(2019, 7, 6, 45, {at: undefined}),
			...outing(2019, 9, 1, 9, {at: undefined}),
		])
		const engine = engineFor(lib)
		engine.watch(2019)
		await landed()
		expect(lib.asked().sort()).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(engine.read(2019).picks.size).toBe(3)
	})

	it('is one more for each large month with neither a favourite nor places: fifteen at the most', async () => {
		// A year off a scanner: a hundred a month, no places, no favourites
		const lib = server(
			Array.from({length: 12}, (_, index) =>
				outing(2010, index + 1, 14, 100, {at: undefined, takenAtOffsetMinutes: undefined}),
			).flat(),
		)
		const engine = engineFor(lib)
		engine.watch(2010)
		await landed()
		const asked = lib.asked()
		expect(asked).toHaveLength(15)
		expect(asked.filter((kind) => kind === 'month')).toHaveLength(12)
		expect(asked).not.toContain('windows')
		expect(engine.read(2010).picks.size).toBe(12)
		expect(engine.read(2010).settled).toBe(true)
	})

	it('falls back to reading large months on their own when the map does not answer, and still has its covers', async () => {
		const lib = server(library())
		lib.state.pointsFail = true
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		// April and October are too large to read whole with the others
		expect(lib.asked().sort()).toEqual(['favourites', 'month', 'month', 'points', 'videos', 'windows'])
		const year = engine.read(2024)
		expect(year.picks.size).toBe(4)
		expect(year.covers).toHaveLength(3)
		// Where the year went is not known, which is not the same as nowhere:
		// nothing is made up, and nothing is settled
		expect(year.story).toBeUndefined()
		expect(year.settled).toBe(false)
	})

	it('has at most three list calls and one points fetch out at once, across every year on screen', async () => {
		const lib = server(library())
		lib.state.hold = true
		const engine = engineFor(lib)
		engine.watch(2024)
		engine.watch(2023)
		await landed()
		expect(lib.calls.filter((call) => call.kind !== 'points')).toHaveLength(3)
		expect(lib.calls.filter((call) => call.kind === 'points')).toHaveLength(1)
		lib.release()
		await landed()
		expect(engine.read(2024).settled && engine.read(2023).settled).toBe(true)
	})

	it('reads a year’s favourites a second page deep, and no deeper', async () => {
		const photos = [...outing(2024, 4, 3, 400, {isFavorite: true}), ...outing(2024, 2, 3, 400, {isFavorite: true})]
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		expect(lib.asked().filter((kind) => kind === 'favourites')).toHaveLength(2)
	})

	it('reads a month on its own when the call for every busiest day was cut short of it', async () => {
		// Twelve busiest days of sixty located and sixty more with no place each: over a thousand
		const photos = Array.from({length: 12}, (_, index) => [
			...outing(2024, index + 1, 10, 60),
			...outing(2024, index + 1, 10, 60, {at: undefined}),
		]).flat()
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const asked = lib.asked()
		expect(asked.filter((kind) => kind === 'windows')).toHaveLength(1)
		// 1,440 in the windows: the oldest months fell off the end of the page
		expect(asked.filter((kind) => kind === 'month')).toHaveLength(3)
		expect(engine.read(2024).picks.size).toBe(12)
	})
})

describe('what a year’s record holds', () => {
	it('has a favourite’s month, and the hero, after the first answer; the rest when theirs come', async () => {
		const photos = library()
		const favourite = photos.find((photo) => photo.id.startsWith('2024-06'))!
		favourite.isFavorite = true
		const lib = server(photos)
		const engine = engineFor(lib)
		const seen: Array<{covers: number; picks: number; settled: boolean}> = []
		engine.subscribe(2024, {}, () => {
			const {covers, picks, settled} = engine.read(2024)
			seen.push({covers: covers.length, picks: picks.size, settled})
		})
		engine.watch(2024)
		await landed()
		const year = engine.read(2024)
		// The hero is the favourite's month as soon as any cover is known, and is never taken back
		expect(seen.find(({picks}) => picks > 0)).toEqual({covers: 1, picks: 1, settled: false})
		expect(year.covers[0]).toBe(june)
		expect(year.picks.get(june)!.cover.id).toBe(favourite.id)
		for (let index = 1; index < seen.length; index++)
			expect(seen[index]!.covers).toBeGreaterThanOrEqual(seen[index - 1]!.covers)
		expect(seen.at(-1)).toEqual({covers: 3, picks: 4, settled: true})
	})

	it('picks from the middle of the busiest day, and from what the map has a place for', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const cover = engine.read(2024).picks.get(april)!.cover
		// The trip's day (90 in Kyoto), not the quiet one later in the month
		expect(new Date(cover.takenAt).getUTCDate()).toBe(3)
	})

	it('says where the year went and which month went there', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const year = engine.read(2024)
		expect(year.story!.map(placeKey)).toEqual(['c:JP'])
		expect(year.places.get(april)).toEqual({type: 'country', iso2: 'JP'})
		expect(year.places.get(october)).toBeNull()
		// A year at home has nothing to say
		engine.watch(2023)
		await landed()
		expect(engine.read(2023).story).toEqual([])
	})

	it('counts the year’s videos, and each month’s', async () => {
		const lib = server([
			...library(),
			...outing(2024, 6, 10, 3, {kind: 'video'}),
			...outing(2024, 12, 26, 1, {kind: 'video'}),
		])
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const year = engine.read(2024)
		expect(year.videos).toBe(4)
		expect([...year.monthVideos!]).toEqual([
			[december, 1],
			[october, 0],
			[june, 3],
			[april, 0],
		])
	})

	it('is the same object until something about it changes', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		const before = engine.read(2024)
		expect(engine.read(2024)).toBe(before)
		engine.watch(2024)
		await landed()
		const after = engine.read(2024)
		expect(after).not.toBe(before)
		expect(engine.read(2024)).toBe(after)
	})
})

describe('who a year is read for', () => {
	it('is not read until a card asks, and only the year asked for', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		await landed()
		expect(lib.asked()).toEqual([])
		engine.watch(2023)
		await landed()
		expect(lib.calls.every((call) => call.year === 2023)).toBe(true)
		expect(engine.read(2024).picks.size).toBe(0)
	})

	it('is read once for a card mounted, unmounted and mounted again in one breath', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)()
		engine.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
	})

	it('is not read at all when its card has gone before its turn', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)()
		await landed()
		expect(lib.asked()).toEqual([])
		expect(engine.read(2024).settled).toBe(false)
		// … and is read when a card next asks
		engine.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
		expect(engine.read(2024).settled).toBe(true)
	})

	it('stops where it is when its cards leave mid-way, keeps what it learned, and starts over when one returns', async () => {
		const lib = server(library())
		lib.state.hold = true
		const engine = engineFor(lib)
		const unwatch = engine.watch(2024)
		await landed()
		unwatch()
		lib.release()
		await landed()
		// The three reads already out came back; the fourth was never sent
		expect(lib.asked().sort()).toEqual(['favourites', 'points', 'videos'])
		expect(engine.read(2024).settled).toBe(false)
		expect(engine.read(2024).videos).toBe(0)
		engine.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
		expect(engine.read(2024).settled).toBe(true)
	})

	it('costs nothing more for a second card of the same year, or a second look', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		const first = engine.watch(2024)
		engine.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
		first()
		engine.watch(2024)()
		engine.watch(2024)
		await vi.advanceTimersByTimeAsync(60_000)
		expect(lib.asked()).toEqual([])
	})
})

describe('staying fresh', () => {
	it('reads a year again when its own counts change, and not when another year’s do', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		engine.watch(2023)
		await landed()
		lib.asked()
		await vi.advanceTimersByTimeAsync(10_000)

		// Ten photos land in 2023
		lib.state.photos.push(...outing(2023, 8, 8, 10))
		summarised(engine, lib)
		await landed()
		expect(lib.calls.every((call) => call.year === 2023)).toBe(true)
		expect(lib.asked(2023)).toHaveLength(4)
		expect(engine.read(2023).picks.has(monthKeyFor(2023, 8))).toBe(true)
	})

	it('reads a year that keeps changing at most once every ten seconds, less often as it goes on, and only while a card of it is on screen', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		const unwatch = engine.watch(2024)
		engine.watch(2023)
		await landed()
		lib.asked()

		// An import into December 2024: a photo a second for a minute
		for (let second = 0; second < 60; second++) {
			lib.state.photos.push(...outing(2024, 12, 28, 1))
			summarised(engine, lib)
			await vi.advanceTimersByTimeAsync(1000)
		}
		// … and less often the longer it goes on: after ten seconds, then twenty, then forty
		const refreshes = lib.asked().filter((kind) => kind === 'favourites')
		expect(refreshes).toHaveLength(3)

		// Off screen it is only stale: read when next seen
		unwatch()
		lib.state.photos.push(...outing(2024, 12, 29, 5))
		summarised(engine, lib)
		await vi.advanceTimersByTimeAsync(60_000)
		expect(lib.asked()).toEqual([])
		engine.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
	})

	it('keeps the picture a card shows through an import, though a newer photo would now be picked', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const shown = engine.read(2024).picks.get(june)!.cover.id
		const hero = engine.read(2024).covers

		// A bigger day lands in June: its middle would be the cover of a month read afresh
		lib.state.photos.push(...outing(2024, 6, 20, 40))
		summarised(engine, lib)
		await vi.advanceTimersByTimeAsync(10_000)
		await landed()
		const june2 = engine.read(2024).picks.get(june)!
		expect(june2.cover.id).toBe(shown)
		expect(engine.read(2024).covers).toEqual(hero)
		expect(engine.read(2024).built!.counts.get(june)).toBe(52)
		// (what would have been picked waits as its runner-up)
		expect(new Date(june2.more[0]!.cover.takenAt).getUTCDate()).toBe(20)
	})

	it('reads every year again when a favourite was made somewhere else', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		lib.asked()
		await vi.advanceTimersByTimeAsync(10_000)
		// On a phone: the counts are as they were, the library has one favourite more
		const favourite = lib.state.photos.find((photo) => photo.id.startsWith('2024-10'))!
		favourite.isFavorite = true
		summarised(engine, lib)
		await landed()
		expect(lib.asked()).toContain('favourites')
		expect(engine.read(2024).picks.get(october)!.cover.id).toBe(favourite.id)
		expect(engine.read(2024).covers[0]).toBe(october)
	})

	it('does not read while a delete of this session’s own is still being carried out', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		lib.asked()
		await vi.advanceTimersByTimeAsync(10_000)

		moveActivity.begin()
		lib.state.photos = lib.state.photos.filter((photo) => !photo.id.startsWith('2024-12-02'))
		summarised(engine, lib)
		await vi.advanceTimersByTimeAsync(30_000)
		expect(lib.asked()).toEqual([])
		moveActivity.end()
		await landed()
		expect(lib.asked().length).toBeGreaterThanOrEqual(4)
	})

	it('reads every year on screen again when the socket comes back, and the rest when next seen', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		const unwatch = engine.watch(2023)
		await landed()
		unwatch()
		lib.asked()
		await vi.advanceTimersByTimeAsync(10_000)

		notifyCoverChange({type: 'reconnect'})
		await landed()
		expect(lib.calls.every((call) => call.year === 2024)).toBe(true)
		expect(lib.asked()).toHaveLength(4)
		engine.watch(2023)
		await landed()
		expect(lib.asked(2023)).toHaveLength(4)
	})

	it('tries a year whose read failed again: later by itself, and at once when the socket is back', async () => {
		const lib = server(library())
		lib.state.listFail = (call) => call.kind === 'favourites'
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		expect(engine.read(2024).settled).toBe(false)
		expect(engine.read(2024).picks.size).toBe(0)
		lib.asked()

		// By itself: after ten seconds, then twenty
		await vi.advanceTimersByTimeAsync(9_999)
		expect(lib.asked()).toEqual([])
		await vi.advanceTimersByTimeAsync(1)
		await landed()
		expect(lib.asked()).toContain('favourites')
		await vi.advanceTimersByTimeAsync(19_000)
		expect(lib.asked()).toEqual([])

		lib.state.listFail = () => false
		notifyCoverChange({type: 'reconnect'})
		await landed()
		expect(engine.read(2024).settled).toBe(true)
		expect(engine.read(2024).picks.size).toBe(4)
	})

	it('leaves a month without its cover when its read fails, keeps the rest, and comes back for it', async () => {
		const lib = server(library())
		lib.state.pointsFail = true
		lib.state.listFail = (call) => call.kind === 'month' && call.filter.dates![0]!.from === Date.UTC(2024, 9, 1)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const year = engine.read(2024)
		expect([...year.picks.keys()].sort()).toEqual([april, june, december])
		expect(year.settled).toBe(false)
		lib.state.listFail = () => false
		lib.state.pointsFail = false
		notifyCoverChange({type: 'library'})
		await vi.advanceTimersByTimeAsync(10_000)
		await landed()
		expect(engine.read(2024).picks.has(october)).toBe(true)
		expect(engine.read(2024).settled).toBe(true)
	})
})

describe('a change made here', () => {
	it('puts a new favourite on its month’s card at once, makes it the year’s hero, and reads the year again', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		const unwatch = engine.watch(2024)
		engine.watch(2023)
		await landed()
		unwatch()
		lib.asked()
		await vi.advanceTimersByTimeAsync(10_000)
		const before = engine.read(2024)
		const untouched = engine.read(2023)

		// Favourited in the grid, with the cards off screen
		const item = lib.state.photos.find((photo) => photo.id.startsWith('2024-12-02'))!
		const asListed = listed(item)
		item.isFavorite = true
		notifyCoverChange({type: 'favorite', ids: [item.id], favorite: true, items: [asListed]})
		const year = engine.read(2024)
		expect(year.picks.get(december)!.cover).toMatchObject({id: item.id, isFavorite: true})
		expect(year.covers[0]).toBe(december)
		// What it showed before waits behind it
		expect(year.picks.get(december)!.more[0]!.cover.id).toBe(before.picks.get(december)!.cover.id)
		// Nothing is read for it while no card of it is on screen …
		summarised(engine, lib)
		await landed()
		expect(lib.asked()).toEqual([])
		// … and no other year is disturbed, then or later
		expect(engine.read(2023).picks).toBe(untouched.picks)
		engine.watch(2024)
		await landed()
		expect(lib.asked(2024).sort()).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(engine.read(2024).picks.get(december)!.cover.id).toBe(item.id)
		expect(engine.read(2024).covers[0]).toBe(december)
	})

	it('asks again for what a card can do without, and does not write down that there was none', async () => {
		const storage = memory()
		const lib = server(library())
		lib.state.pointsFail = true
		lib.state.listFail = (call) => call.kind === 'videos'
		const engine = engineFor(lib, {storage})
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(500)
		// Its covers are on its card; where it went and its videos are not known
		expect(engine.read(2024).covers).toHaveLength(3)
		expect(engine.read(2024).story).toBeUndefined()
		expect(engine.read(2024).videos).toBeUndefined()
		expect(engine.read(2024).settled).toBe(false)
		// … and a year that was not read whole is not kept as though it had been
		expect(storage.kept.size).toBe(0)
		lib.asked()

		// The hiccup is over: ten seconds on, with its card still on screen
		lib.state.pointsFail = false
		lib.state.listFail = () => false
		await vi.advanceTimersByTimeAsync(10_000)
		await landed()
		expect(lib.asked()).toEqual(expect.arrayContaining(['points', 'videos']))
		expect(engine.read(2024).story!.map(placeKey)).toEqual(['c:JP'])
		expect(engine.read(2024).videos).toBe(0)
		expect(engine.read(2024).settled).toBe(true)
		await vi.advanceTimersByTimeAsync(500)
		expect(storage.kept.size).toBe(1)
	})

	it('asks less and less often for what a card can do without while it will not come', async () => {
		const lib = server(library())
		lib.state.pointsFail = true
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		lib.asked()
		// Ten seconds, twenty, forty, eighty … and never more than ten minutes apart
		await vi.advanceTimersByTimeAsync(10 * 60_000)
		expect(lib.asked().filter((kind) => kind === 'points')).toHaveLength(5)
		await vi.advanceTimersByTimeAsync(30 * 60_000)
		expect(lib.asked().filter((kind) => kind === 'points')).toHaveLength(3)
	})

	it('lets a cover go when it is unfavourited: its month is picked as one without a favourite is', async () => {
		const photos = library()
		const item = photos.find((photo) => photo.id.startsWith('2024-06'))!
		item.isFavorite = true
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()

		const asListed = listed(item)
		item.isFavorite = false
		notifyCoverChange({type: 'favorite', ids: [item.id], favorite: false, items: [asListed]})
		// Until the month has been read again it is the photo on the card still
		expect(engine.read(2024).picks.get(june)!.cover).toMatchObject({id: item.id, isFavorite: false})
		summarised(engine, lib)
		await landed()
		expect(lib.asked()).toContain('favourites')
		// … and then it is the month's own pick: the middle of its day
		const picked = engine.read(2024).picks.get(june)!.cover
		expect(picked.isFavorite).toBe(false)
		expect(picked.id).not.toBe(item.id)
	})

	it('lets a cover go when it was unfavourited somewhere else', async () => {
		const photos = library()
		const item = photos.find((photo) => photo.id.startsWith('2024-06'))!
		item.isFavorite = true
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		expect(engine.read(2024).picks.get(june)!.cover.id).toBe(item.id)

		// Nothing here was told: the library's count of favourites is one fewer
		item.isFavorite = false
		summarised(engine, lib)
		await landed()
		const picked = engine.read(2024).picks.get(june)!.cover
		expect(picked.isFavorite).toBe(false)
		expect(picked.id).not.toBe(item.id)
	})

	it('moves a card to its runner-up the moment its cover is deleted, with no hole', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()
		const before = engine.read(2024)
		const hero = before.covers[0]!
		const shown = before.picks.get(hero)!

		moveActivity.begin()
		const deleted = lib.state.photos.find((photo) => photo.id === shown.cover.id)!
		const asListed = listed(deleted)
		notifyCoverChange({type: 'removed', ids: [deleted.id], items: [asListed]})
		const year = engine.read(2024)
		expect(year.picks.get(hero)!.cover.id).toBe(shown.more[0]!.cover.id)
		expect(year.covers).toEqual(before.covers)

		// The server gets to it, the summary says so, and the year is read again
		lib.state.photos = lib.state.photos.filter((photo) => photo !== deleted)
		summarised(engine, lib)
		moveActivity.end()
		await landed()
		expect(lib.asked()).toContain('favourites')
		expect(engine.read(2024).picks.get(hero)!.cover.id).not.toBe(deleted.id)
		expect(engine.read(2024).covers).toEqual(before.covers)
	})

	it('drops a month from the year card when the last photo of it is deleted, and fills its place', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const before = engine.read(2024).covers
		// October is one of its three
		expect(before).toContain(october)
		const gone = lib.state.photos.filter((photo) => photo.id.startsWith('2024-10'))
		lib.state.photos = lib.state.photos.filter((photo) => !gone.includes(photo))
		notifyCoverChange({type: 'removed', ids: gone.map(({id}) => id), items: []})
		summarised(engine, lib)
		const year = engine.read(2024)
		expect(year.picks.has(october)).toBe(false)
		expect(year.covers).toHaveLength(3)
		expect(year.covers).toEqual([...before.filter((key) => key !== october), june])
	})

	it('takes a photo that would not load off its card, and reads its year again', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()
		const shown = engine.read(2024).picks.get(october)!
		lib.state.photos = lib.state.photos.filter((photo) => photo.id !== shown.cover.id)

		notifyCoverChange({type: 'missing', id: shown.cover.id})
		expect(engine.read(2024).picks.get(october)!.cover.id).toBe(shown.more[0]!.cover.id)
		await landed()
		expect(lib.asked()).toContain('favourites')
	})

	it('does not take back a photo that would not load, though the lists still hold it', async () => {
		// A favourite, which any read would put straight back on its card
		const photos = library()
		const lib = server(photos)
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		const first = engine.read(2024).picks.get(october)!
		const broken = photos.find((photo) => photo.id === first.more[0]!.cover.id)!
		broken.isFavorite = true
		notifyCoverChange({type: 'favorite', ids: [broken.id], favorite: true, items: [{...broken, isFavorite: false}]})
		await vi.advanceTimersByTimeAsync(10_000)
		await landed()
		expect(engine.read(2024).picks.get(october)!.cover.id).toBe(broken.id)

		// Its file is there and cannot be drawn: the server goes on listing it
		notifyCoverChange({type: 'missing', id: broken.id})
		expect(engine.read(2024).picks.get(october)?.cover.id).not.toBe(broken.id)
		await vi.advanceTimersByTimeAsync(10_000)
		await landed()
		const after = engine.read(2024).picks.get(october)!
		expect(after).toBeDefined()
		expect([after.cover.id, ...after.more.map(({cover}) => cover.id)]).not.toContain(broken.id)
	})

	it('reads the year of a restored photo again', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		engine.watch(2023)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()
		const [restored] = outing(2023, 3, 2, 1)
		notifyCoverChange({type: 'restored', ids: [restored!.id], items: [restored!]})
		await landed()
		expect(lib.calls.every((call) => call.year === 2023)).toBe(true)
		expect(lib.asked()).toHaveLength(4)
	})
})

describe('a cover deleted somewhere else', () => {
	it('is checked for when its month has lost photos, and replaced when it is gone', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()
		// A bigger day lands in June (so its cover is no longer in what a read brings) …
		lib.state.photos.push(...outing(2024, 6, 20, 80))
		summarised(engine, lib)
		await landed()
		const shown = engine.read(2024).picks.get(june)!.cover
		expect(new Date(shown.takenAt).getUTCDate()).toBe(9)
		expect(lib.asked()).not.toContain('verify')
		await vi.advanceTimersByTimeAsync(10_000)

		// … and then the cover is deleted on another device
		lib.state.photos = lib.state.photos.filter((photo) => photo.id !== shown.id)
		summarised(engine, lib)
		await landed()
		expect(lib.asked()).toContain('verify')
		const june2 = engine.read(2024).picks.get(june)!.cover
		expect(june2.id).not.toBe(shown.id)
		expect(new Date(june2.takenAt).getUTCDate()).toBe(20)
	})

	it('is kept when it is some other photo of the month that went', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		engine.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(10_000)
		lib.state.photos.push(...outing(2024, 6, 20, 80))
		summarised(engine, lib)
		await landed()
		const shown = engine.read(2024).picks.get(june)!.cover
		await vi.advanceTimersByTimeAsync(10_000)
		lib.asked()

		const other = lib.state.photos.find((photo) => photo.id.startsWith('2024-06-20'))!
		lib.state.photos = lib.state.photos.filter((photo) => photo !== other)
		summarised(engine, lib)
		await landed()
		expect(lib.asked()).toContain('verify')
		expect(engine.read(2024).picks.get(june)!.cover.id).toBe(shown.id)
	})
})

describe('between visits', () => {
	it('draws every year it has seen from memory, and asks for nothing while the library is as it was', async () => {
		const storage = memory()
		const lib = server(library())
		const first = engineFor(lib, {storage})
		first.watch(2024)
		await landed()
		await vi.advanceTimersByTimeAsync(500)
		const known = first.read(2024)
		expect(storage.kept.size).toBe(1)
		lib.asked()

		const second = engineFor(lib, {storage})
		// Before anything is asked: its covers are there in the first frame
		const year = second.read(2024)
		expect(year.settled).toBe(true)
		expect(year.covers).toEqual(known.covers)
		expect([...year.picks].map(([key, {cover}]) => [key, cover])).toEqual(
			[...known.picks].map(([key, {cover}]) => [key, cover]),
		)
		expect(year.story).toEqual(known.story)
		expect(year.videos).toBe(0)
		second.watch(2024)
		await vi.advanceTimersByTimeAsync(60_000)
		expect(lib.asked()).toEqual([])
	})

	it('reads a remembered year again when the library has changed since, and keeps its pictures', async () => {
		const storage = memory()
		const lib = server(library())
		const first = engineFor(lib, {storage})
		first.watch(2024)
		await landed()
		first.flush()
		const known = first.read(2024)
		lib.asked()

		lib.state.photos.push(...outing(2024, 8, 14, 25))
		const second = engineFor(lib, {storage})
		second.watch(2024)
		await landed()
		expect(lib.asked()).toHaveLength(4)
		const year = second.read(2024)
		expect(year.picks.has(monthKeyFor(2024, 8))).toBe(true)
		for (const [key, pick] of known.picks) expect(year.picks.get(key)!.cover.id).toBe(pick.cover.id)
		expect(year.covers).toEqual(known.covers)
	})

	it('remembers a favourite made with the cards off screen, and that its year is still to be read', async () => {
		const storage = memory()
		const lib = server(library())
		const first = engineFor(lib, {storage})
		first.watch(2024)()
		first.watch(2023)
		await landed()
		const unwatch = first.watch(2024)
		await landed()
		unwatch()
		const item = lib.state.photos.find((photo) => photo.id.startsWith('2024-12-02'))!
		const asListed = listed(item)
		item.isFavorite = true
		notifyCoverChange({type: 'favorite', ids: [item.id], favorite: true, items: [asListed]})
		await vi.advanceTimersByTimeAsync(500)
		lib.asked()

		const second = engineFor(lib, {storage})
		expect(second.read(2024).picks.get(december)!.cover.id).toBe(item.id)
		second.watch(2023)
		second.watch(2024)
		await landed()
		// 2024 is read again (its favourites changed); 2023 is as it was
		expect(lib.calls.every((call) => call.year === 2024)).toBe(true)
		expect(lib.asked()).toHaveLength(4)
	})

	it('keeps each account’s covers to itself', async () => {
		const storage = memory()
		const lib = server(library())
		const engine = engineFor(lib, {storage})
		engine.watch(2024)
		await landed()
		engine.flush()
		lib.asked()

		// Someone else signs in on the same browser
		const other = engineFor(lib, {storage, userId: 'luna'})
		expect(other.read(2024).picks.size).toBe(0)
		expect(other.read(2024).settled).toBe(false)
		// … and the first account's are there again when it is back
		other.setUser('mayank')
		expect(other.read(2024).settled).toBe(true)
		expect(other.read(2024).covers).toEqual(engine.read(2024).covers)
	})

	it('reads nothing for no account', async () => {
		const lib = server(library())
		const storage = memory()
		const engine = engineFor(lib, {storage, userId: undefined})
		engine.watch(2024)
		await landed()
		engine.flush()
		expect(storage.kept.size).toBe(0)
	})
})

describe('covers picked from part of the library', () => {
	it('carry the base filter in every read, and are kept apart from the Library’s', async () => {
		const lib = server(library())
		const engine = engineFor(lib)
		const base = {sourceIds: ['umbrel:0']}
		engine.watch(2024, base)
		await landed()
		expect(lib.calls).toHaveLength(4)
		expect(lib.calls.every((call) => call.filter.sourceIds?.[0] === 'umbrel:0')).toBe(true)
		expect(engine.read(2024, base).settled).toBe(true)
		expect(engine.read(2024).settled).toBe(false)
	})
})
