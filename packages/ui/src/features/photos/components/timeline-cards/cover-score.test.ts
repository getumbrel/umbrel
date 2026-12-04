import {describe, expect, it} from 'vitest'

import {monthKeyFor, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Item} from '@/features/photos/hooks/use-items'

import {
	coverOf,
	localDayOf,
	monthPick,
	pickWithout,
	rank,
	scoreOf,
	scoreParts,
	stickyCovers,
	stickyPick,
	toneOf,
	yearCovers,
	yearWeight,
	type MonthPick,
	type YearMonth,
} from './cover-score'
import {JULY_2026, JULY_2026_LOCATED, JULY_2026_PHOTOGRAPH} from './cover-score.fixtures'

// A photograph a phone took, as plain as they come: 4:3, large, mid grey-green
const photo = (id: string, overrides: Partial<Item> = {}): Item => ({
	id,
	kind: 'photo',
	takenAt: Date.UTC(2024, 3, 3, 12),
	takenAtOffsetMinutes: 0,
	width: 4032,
	height: 3024,
	tint: 0x6a7a5a,
	isFavorite: false,
	...overrides,
})
// Alone on its day, in the middle of it
const ALONE = {sameDay: 1, position: 0.5}
const parts = (overrides: Partial<Item> = {}, context = {}) => scoreParts(photo('a', overrides), {...ALONE, ...context})

// A seeded shuffle, so a failure can be run again
function shuffled<T>(items: readonly T[], seed: number) {
	const out = [...items]
	let state = seed
	for (let index = out.length - 1; index > 0; index--) {
		state = (state * 1103515245 + 12345) & 0x7fffffff
		const other = state % (index + 1)
		;[out[index], out[other]] = [out[other]!, out[index]!]
	}
	return out
}

describe('what each thing about a photo is worth', () => {
	it.each([
		['a favourite', {isFavorite: true}, {favourite: 1000}],
		['a video', {kind: 'video' as const}, {video: -150}],
		['a favourite video', {kind: 'video' as const, isFavorite: true}, {video: -50, favourite: 1000}],
		['a screenshot', {subKind: 'screenshot' as const}, {subKind: -600}],
		['a 360° photo', {subKind: 'spherical' as const}, {subKind: -400}],
		['a panorama', {subKind: 'panorama' as const}, {subKind: -60}],
		['a live photo', {subKind: 'live' as const}, {subKind: 20}],
		['a file no camera wrote (no time zone)', {takenAtOffsetMinutes: undefined}, {camera: 0}],
		['a file a camera wrote', {takenAtOffsetMinutes: -480}, {camera: 120}],
		['a wide photo (3:2)', {width: 3000, height: 2000}, {shape: 120}],
		['a 4:3 photo', {}, {shape: 120}],
		['a square', {width: 3000, height: 3000}, {shape: 60}],
		['a 3:4 portrait', {width: 3024, height: 4032}, {shape: 0}],
		['a 9:16 portrait', {width: 2160, height: 3840}, {shape: -200}],
		['a 3:1 panorama crop', {width: 6000, height: 2000}, {shape: -20}],
		['a strip', {width: 8000, height: 1000}, {shape: -200}],
		['a tiny file', {width: 640, height: 480}, {size: -300}],
		['a small file', {width: 1200, height: 900}, {size: -80}],
		['a large enough file', {width: 1500, height: 1000}, {size: 0}],
		['a nearly black frame', {tint: 0x0a0a0a}, {light: -120, colour: 0}],
		['a nearly white page', {tint: 0xf4f2ee}, {light: -120, colour: 0}],
		['a black and white photo', {tint: 0x808080}, {light: 0, colour: 0}],
		['a flat-colour graphic', {tint: 0x1030d0}, {colour: -100}],
		['a photo with some colour in it', {tint: 0x6a7a5a}, {light: 0, colour: 40}],
		['a muted photo', {tint: 0x7a7a70}, {colour: 0}],
		// Very saturated for how dark it is, and a photograph all the same (June 2026 on the dev library)
		['a campfire at dusk', {tint: 0x6b462a}, {light: 0, colour: 40}],
		['an item with no tint yet', {tint: undefined}, {light: 0, colour: 0}],
	])('%s', (_name, overrides, expected) => {
		expect(parts(overrides)).toMatchObject(expected)
	})

	it('counts a place only when the map was asked and has one', () => {
		expect(parts({}, {located: true}).place).toBe(120)
		expect(parts({}, {located: false}).place).toBe(0)
		expect(parts({}).place).toBe(0)
	})

	it('favours the busiest day, up to twenty photos, and the middle of it', () => {
		expect(parts({}, {sameDay: 1}).day).toBe(10)
		expect(parts({}, {sameDay: 10}).day).toBe(100)
		expect(parts({}, {sameDay: 20}).day).toBe(200)
		expect(parts({}, {sameDay: 900}).day).toBe(200)
		// A busy day of files no camera wrote counts half: it may be a batch of downloads
		expect(parts({takenAtOffsetMinutes: undefined}, {sameDay: 10}).day).toBe(50)
		expect(parts({takenAtOffsetMinutes: undefined}, {sameDay: 900}).day).toBe(100)
		expect(parts({}, {position: 0.5}).middle).toBe(60)
		expect(parts({}, {position: 0}).middle).toBe(0)
		expect(parts({}, {position: 1}).middle).toBe(0)
		expect(parts({}, {position: 0.25}).middle).toBe(30)
	})

	it('adds up', () => {
		const item = photo('a', {isFavorite: true, subKind: 'live'})
		const context = {located: true, sameDay: 20, position: 0.5}
		// favourite, live, camera, place, shape, colour, day, middle
		expect(scoreOf(item, context)).toBe(1000 + 20 + 120 + 120 + 120 + 40 + 200 + 60)
	})
})

describe('tone', () => {
	it('reads lightness and colourfulness from an average colour', () => {
		expect(toneOf(0x000000)).toEqual({luma: 0, chroma: 0, saturation: 0})
		expect(toneOf(0xffffff)).toEqual({luma: 1, chroma: 0, saturation: 0})
		expect(toneOf(0xff0000)).toMatchObject({chroma: 1, saturation: 1})
		// A dark warm colour: saturated, with little chroma
		expect(toneOf(0x30200f)!.saturation).toBeGreaterThan(0.6)
		expect(toneOf(0x30200f)!.chroma).toBeLessThan(0.15)
		expect(toneOf(0x808080)!.luma).toBeCloseTo(0.5, 2)
		expect(toneOf(undefined)).toBeUndefined()
		// (the map's points say -1 for no tint)
		expect(toneOf(-1)).toBeUndefined()
	})
})

describe('the day a photo belongs to', () => {
	it('is the day where it was taken, by its own clock', () => {
		// 31 December, 18:06 in California is 1 January in UTC
		const taken = Date.UTC(2020, 0, 1, 2, 6)
		expect(localDayOf({takenAt: taken, takenAtOffsetMinutes: -480})).toBe(
			localDayOf({takenAt: Date.UTC(2019, 11, 31, 12)}),
		)
		expect(localDayOf({takenAt: taken})).toBe(localDayOf({takenAt: Date.UTC(2020, 0, 1, 12)}))
	})
})

describe('a month’s cover', () => {
	// A quiet day of two, and an outing of nine the day after
	const quiet = [0, 1].map((index) => photo(`quiet-${index}`, {takenAt: Date.UTC(2024, 3, 2, 10 + index)}))
	const outing = Array.from({length: 9}, (_, index) =>
		photo(`outing-${index}`, {takenAt: Date.UTC(2024, 3, 3, 9 + index)}),
	)

	it('is from the middle of the busiest day', () => {
		expect(monthPick([...quiet, ...outing])!.cover.id).toBe('outing-4')
	})

	it('is the same whatever order the candidates came in', () => {
		const candidates = [...quiet, ...outing, photo('fav', {isFavorite: true, takenAt: Date.UTC(2024, 3, 9)})]
		const expected = rank(candidates).map(({item}) => item.id)
		for (let seed = 1; seed <= 20; seed++)
			expect(rank(shuffled(candidates, seed)).map(({item}) => item.id)).toEqual(expected)
	})

	it('breaks a tie by the newer photo, then by id', () => {
		// Two pairs, each pair taken at one moment on its own day: all four score the same
		const older = ['d', 'b'].map((id) => photo(id, {takenAt: Date.UTC(2024, 3, 1, 12)}))
		const newer = ['c', 'a'].map((id) => photo(id, {takenAt: Date.UTC(2024, 3, 2, 12)}))
		const ranked = rank([...older, ...newer])
		expect(new Set(ranked.map(({score}) => score)).size).toBe(1)
		expect(ranked.map(({item}) => item.id)).toEqual(['a', 'c', 'b', 'd'])
	})

	it('is a favourite whenever there is one, whatever else the month holds', () => {
		const favourite = photo('fav', {
			isFavorite: true,
			kind: 'video',
			width: 640,
			height: 1138,
			tint: 0x050505,
			takenAtOffsetMinutes: undefined,
		})
		expect(monthPick([...outing, favourite])!.cover).toEqual(coverOf(favourite))
	})

	it('is a screenshot only when the month holds nothing else', () => {
		// As a phone saves them: tall, with no time zone
		const shots = [0, 1].map((index) =>
			photo(`shot-${index}`, {
				subKind: 'screenshot',
				width: 1179,
				height: 2556,
				takenAtOffsetMinutes: undefined,
				takenAt: Date.UTC(2024, 3, 5, index),
			}),
		)
		expect(monthPick(shots)!.cover.id).toMatch(/^shot-/)
		// One dull photo (small, tall, grey, no time zone) still goes before them
		const dull = photo('dull', {width: 720, height: 1280, tint: 0x808080, takenAtOffsetMinutes: undefined})
		expect(monthPick([...shots, dull])!.cover.id).toBe('dull')
	})

	it('is a video’s still when the month is only videos', () => {
		const videos = [0, 1, 2].map((index) =>
			photo(`video-${index}`, {kind: 'video', takenAt: Date.UTC(2024, 3, 5, index)}),
		)
		expect(monthPick(videos)!.cover).toMatchObject({kind: 'video', id: 'video-1'})
	})

	it('is nothing for no candidates', () => {
		expect(monthPick([])).toBeUndefined()
	})

	it('counts an item that came from two reads once', () => {
		expect(rank([...outing, ...outing])).toHaveLength(9)
		expect(monthPick([...outing, ...outing])!.score).toBe(monthPick(outing)!.score)
	})

	it('keeps two runners-up, from other days when there are any', () => {
		const pick = monthPick([...quiet, ...outing, photo('third', {takenAt: Date.UTC(2024, 3, 7)})])!
		expect(pick.more).toHaveLength(2)
		const days = [pick, ...pick.more].map(({cover}) => new Date(cover.takenAt).getUTCDate())
		expect(new Set(days).size).toBe(3)
		// … and from the same day when it is the only one
		expect(monthPick(outing)!.more.map(({cover}) => cover.id)).toEqual(['outing-5', 'outing-3'])
	})

	it('picks the one photograph out of a real month of graphics (July 2026 on the dev library)', () => {
		expect(JULY_2026).toHaveLength(48)
		// With the map's word for it, and by the camera's time zone alone when the map does not answer
		expect(monthPick(JULY_2026, JULY_2026_LOCATED)!.cover.id).toBe(JULY_2026_PHOTOGRAPH)
		expect(monthPick(JULY_2026)!.cover.id).toBe(JULY_2026_PHOTOGRAPH)
		// Without either it would not: nothing else tells it from the tiles
		const plain = JULY_2026.map((item) => ({...item, takenAtOffsetMinutes: undefined}))
		expect(monthPick(plain)!.cover.id).not.toBe(JULY_2026_PHOTOGRAPH)
		// It wins by a margin, not by a tie-break
		const [first, second] = rank(JULY_2026)
		expect(first!.score - second!.score).toBeGreaterThanOrEqual(50)
		// … and the screenshot is last of all
		expect(rank(JULY_2026, JULY_2026_LOCATED).at(-1)!.item.subKind).toBe('screenshot')
	})
})

describe('a cover that has been shown', () => {
	const pick = (id: string, score: number, overrides: Partial<Item> = {}, more: MonthPick['more'] = []): MonthPick => ({
		cover: coverOf(photo(id, overrides)),
		score,
		more,
	})

	it('is kept when a newer read likes another one better', () => {
		const shown = pick('shown', 300)
		const fresh = pick('fresh', 500, {}, [pick('next', 450)])
		const kept = stickyPick(shown, fresh)!
		expect(kept.cover.id).toBe('shown')
		expect(kept.score).toBe(300)
		// The runners-up follow the newer read
		expect(kept.more.map(({cover}) => cover.id)).toEqual(['fresh', 'next'])
	})

	it('gives way to a favourite when it is not one', () => {
		const fresh = pick('fresh', 1300, {isFavorite: true})
		expect(stickyPick(pick('shown', 300), fresh)).toBe(fresh)
		// … and not when it is one itself
		expect(stickyPick(pick('shown', 1200, {isFavorite: true}), fresh)!.cover.id).toBe('shown')
	})

	it('gives way when it is gone', () => {
		const shown = pick('shown', 300)
		expect(stickyPick(shown, pick('fresh', 200), true)!.cover.id).toBe('fresh')
		// A read made while it was still being deleted can hold it yet: it is not picked again
		const stale = pick('shown', 300, {}, [pick('next', 250), pick('last', 200)])
		expect(stickyPick(shown, stale, true)).toMatchObject({cover: {id: 'next'}, more: [{cover: {id: 'last'}}]})
		expect(stickyPick(shown, undefined, true)).toBeUndefined()
	})

	it('takes what the newer read says of it when that read picked it too', () => {
		const fresh = pick('shown', 320, {isFavorite: true})
		expect(stickyPick(pick('shown', 300), fresh)).toBe(fresh)
	})

	it('is whatever there is when only one side has anything', () => {
		const shown = pick('shown', 300)
		expect(stickyPick(undefined, shown)).toBe(shown)
		expect(stickyPick(shown, undefined)).toBe(shown)
		expect(stickyPick(undefined, undefined)).toBeUndefined()
	})

	it('hands over to its runner-up when it is deleted', () => {
		const shown = pick('shown', 300, {}, [pick('next', 250), pick('last', 200)])
		expect(pickWithout(shown, new Set(['shown']))).toMatchObject({
			cover: {id: 'next'},
			score: 250,
			more: [{cover: {id: 'last'}}],
		})
		expect(pickWithout(shown, new Set(['next']))).toMatchObject({cover: {id: 'shown'}, more: [{cover: {id: 'last'}}]})
		expect(pickWithout(shown, new Set(['shown', 'next', 'last']))).toBeUndefined()
	})
})

describe('a year’s three', () => {
	const month = (
		month: number,
		count: number,
		score: number | undefined,
		overrides: Partial<Item> = {},
	): YearMonth => ({
		key: monthKeyFor(2024, month),
		count,
		pick:
			score === undefined
				? undefined
				: {cover: coverOf(photo(`m${month}`, {tint: month * 0x151515, ...overrides})), score},
	})
	const keys = (...months: number[]): MonthKey[] => months.map((entry) => monthKeyFor(2024, entry))

	it('weighs a month by its cover and by how much of the year it held', () => {
		expect(yearWeight(month(4, 40, 500), 40)).toBe(500 + 150)
		expect(yearWeight(month(4, 120, 500), 40)).toBe(500 + 300)
		expect(yearWeight(month(4, 5, 500), 40)).toBe(500 + Math.round(150 * Math.log2(1.125)))
		expect(yearWeight(month(4, 40, undefined), 40)).toBe(-Infinity)
	})

	it('takes the hero from the month that mattered, then two from other times of the year', () => {
		const months = [
			month(1, 20, 400),
			month(3, 20, 420),
			month(4, 198, 450),
			month(5, 30, 600),
			month(9, 20, 410),
			month(12, 60, 430),
		]
		// April held most of the year; May has the best cover but is next to it
		expect(yearCovers(months, {complete: true})).toEqual(keys(4, 12, 9))
	})

	it('settles for a neighbour when the year has nothing else', () => {
		const months = [month(4, 20, 500), month(5, 20, 450), month(6, 20, 400)]
		expect(yearCovers(months, {complete: true})).toEqual(keys(4, 6, 5))
	})

	it('prefers a cover of another colour to one of the same', () => {
		const months = [
			month(1, 20, 500, {tint: 0x406080}),
			month(4, 20, 480, {tint: 0x426282}),
			month(7, 20, 470, {tint: 0xa06030}),
			month(10, 20, 460, {tint: 0x30a060}),
		]
		// April's is January's picture again in colour: July and October go before it
		expect(yearCovers(months, {complete: true})).toEqual(keys(1, 7, 10))
	})

	it('puts a favourite before anything that is not one, however small its month', () => {
		const months = [month(2, 2, 1100, {isFavorite: true}), month(4, 400, 680), month(8, 300, 670), month(11, 200, 660)]
		expect(yearCovers(months, {complete: true})).toEqual(keys(2, 4, 8))
	})

	it('spreads its favourites over the year too', () => {
		const favourite = {isFavorite: true}
		const months = [
			month(4, 50, 1500, favourite),
			month(5, 50, 1490, favourite),
			month(9, 50, 1300, favourite),
			month(12, 50, 1200, favourite),
		]
		expect(yearCovers(months, {complete: true})).toEqual(keys(4, 9, 12))
	})

	it('shows what a year has when that is less than three', () => {
		expect(yearCovers([month(6, 9, 300)], {complete: true})).toEqual(keys(6))
		expect(yearCovers([month(6, 9, 300), month(8, 3, 310)], {complete: true})).toEqual(keys(6, 8))
		expect(yearCovers([], {complete: true})).toEqual([])
		expect(yearCovers([month(6, 9, undefined)], {complete: true})).toEqual([])
	})

	it('is a subset of the year’s month covers, each month once', () => {
		const months = Array.from({length: 12}, (_, index) => month(index + 1, 10 + index, 300 + ((index * 37) % 90)))
		const covers = yearCovers(months, {complete: true})
		expect(covers).toHaveLength(3)
		expect(new Set(covers).size).toBe(3)
		for (const key of covers) expect(months.some((entry) => entry.key === key)).toBe(true)
	})

	it('is the same whatever order the months are in', () => {
		const months = Array.from({length: 12}, (_, index) => month(index + 1, 10 + index, 300 + ((index * 37) % 90)))
		const expected = yearCovers(months, {complete: true})
		for (let seed = 1; seed <= 10; seed++)
			expect(yearCovers(shuffled(months, seed), {complete: true})).toEqual(expected)
	})

	describe('while covers are still arriving', () => {
		const favourite = {isFavorite: true}

		it('picks nothing until a favourite is known or every month is in', () => {
			expect(yearCovers([month(4, 50, 500), month(9, 20, undefined)], {complete: false})).toEqual([])
		})

		it('picks its favourites at once, and what it picks is the start of what it ends with', () => {
			const early = [
				month(2, 10, 1200, favourite),
				month(4, 198, undefined),
				month(9, 20, undefined),
				month(12, 60, undefined),
			]
			const late = [month(2, 10, 1200, favourite), month(4, 198, 450), month(9, 20, 410), month(12, 60, 430)]
			expect(yearCovers(early, {complete: false})).toEqual(keys(2))
			const final = yearCovers(late, {complete: true})
			expect(final).toEqual(keys(2, 4, 12))
			expect(final.slice(0, 1)).toEqual(yearCovers(early, {complete: false}))
			// Three favourite months are the whole card, before anything else is read
			const three = [
				month(2, 10, 1200, favourite),
				month(6, 10, 1150, favourite),
				month(10, 10, 1100, favourite),
				month(4, 198, undefined),
			]
			expect(yearCovers(three, {complete: false})).toEqual(keys(2, 6, 10))
		})
	})

	describe('once a card shows them', () => {
		const months = [month(1, 20, 400), month(4, 198, 450), month(9, 20, 410), month(12, 60, 430)]
		const shown = keys(4, 12, 9)

		it('stay as they are when nothing about them changed', () => {
			expect(stickyCovers(shown, months, true)).toEqual(shown)
		})

		it('stay when another month’s cover now scores higher', () => {
			const better = months.map((entry) => (entry.key === monthKeyFor(2024, 1) ? month(1, 300, 690) : entry))
			expect(yearCovers(better, {complete: true})[0]).toBe(monthKeyFor(2024, 1))
			expect(stickyCovers(shown, better, true)).toEqual(shown)
		})

		it('make way for a favourite: favouriting a photo is how a cover is chosen', () => {
			const favourited = months.map((entry) =>
				entry.key === monthKeyFor(2024, 1) ? month(1, 20, 1400, {isFavorite: true}) : entry,
			)
			expect(stickyCovers(shown, favourited, true)).toEqual(keys(1, 4, 12))
			// … and a favourite among the two beside the hero becomes the hero
			const side = months.map((entry) =>
				entry.key === monthKeyFor(2024, 9) ? month(9, 20, 1410, {isFavorite: true}) : entry,
			)
			expect(stickyCovers(shown, side, true)[0]).toBe(monthKeyFor(2024, 9))
		})

		it('do not shrink for a favourite found while other covers are still arriving', () => {
			// A refresh: a new month (June) has no cover yet, and January has a favourite now
			const favourited = [
				...months.map((entry) => (entry.key === monthKeyFor(2024, 1) ? month(1, 20, 1400, {isFavorite: true}) : entry)),
				month(6, 5, undefined),
			]
			expect(stickyCovers(shown, favourited, false)).toEqual(keys(1, 4, 12))
		})

		it('are filled in around what is left when a month’s cover goes', () => {
			const gone = months.filter((entry) => entry.key !== monthKeyFor(2024, 12))
			expect(stickyCovers(shown, gone, true)).toEqual(keys(4, 9, 1))
		})

		it('grow from one to three as the rest of the year arrives', () => {
			const early = [month(2, 10, 1200, {isFavorite: true}), month(4, 198, undefined), month(9, 20, undefined)]
			const first = stickyCovers([], early, false)
			expect(first).toEqual(keys(2))
			const late = [month(2, 10, 1200, {isFavorite: true}), month(4, 198, 450), month(9, 20, 410)]
			expect(stickyCovers(first, late, true)).toEqual(keys(2, 4, 9))
		})
	})
})
