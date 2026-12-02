import {describe, expect, it} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'

import type {CoverPick} from './cover-score'
import {packYear, readCovers, unpackYear, writeCovers, type YearCovers} from './cover-store'

const april = monthKeyFor(2024, 4)
const may = monthKeyFor(2024, 5)
const pick = (id: string, score: number, overrides: Partial<CoverPick['cover']> = {}): CoverPick => ({
	cover: {
		id,
		kind: 'photo',
		takenAt: Date.UTC(2024, 3, 3),
		width: 4032,
		height: 3024,
		tint: 0x6a7a5a,
		isFavorite: false,
		...overrides,
	},
	score,
})

const year: YearCovers = {
	picks: new Map([
		[may, {...pick('may', 420, {kind: 'video', tint: undefined}), more: []}],
		[april, {...pick('april', 1480, {isFavorite: true}), more: [pick('second', 610), pick('third', 600)]}],
	]),
	covers: [april, may],
	videos: 21,
	monthVideos: new Map([
		[may, 20],
		[april, 1],
	]),
	story: [
		{type: 'country', iso2: 'JP'},
		{type: 'region', iso2: 'US', region: 'Hawaii'},
		{type: 'country', iso2: '', name: 'Somaliland'},
	],
	places: new Map([
		[may, null],
		[april, {type: 'country', iso2: 'JP'}],
	]),
	built: {
		counts: new Map([
			[may, 8],
			[april, 198],
		]),
		favorites: 143,
	},
}

function memory(initial: Record<string, string> = {}) {
	const kept = new Map(Object.entries(initial))
	return {
		kept,
		getItem: (key: string) => kept.get(key) ?? null,
		setItem: (key: string, value: string) => void kept.set(key, value),
		removeItem: (key: string) => void kept.delete(key),
	}
}

describe('a year’s covers, kept', () => {
	it('come back as they were, with one runner-up to each cover', () => {
		const back = unpackYear(JSON.parse(JSON.stringify(packYear(year))))
		expect(back).toEqual({
			...year,
			picks: new Map([
				[may, year.picks.get(may)],
				[april, {...year.picks.get(april)!, more: [pick('second', 610)]}],
			]),
		})
		// In the order they were: what they are checked against reads the same
		expect([...back.built!.counts.keys()]).toEqual([may, april])
	})

	it('are about three kilobytes for a full year', () => {
		const id = (index: number) => index.toString(16).padStart(64, 'a')
		const months = Array.from({length: 12}, (_, index) => monthKeyFor(2024, 12 - index))
		const full: YearCovers = {
			picks: new Map(
				months.map((key, index) => [
					key,
					{...pick(id(index), 600), more: [pick(id(index + 20), 500), pick(id(index + 40), 400)]},
				]),
			),
			covers: months.slice(0, 3),
			videos: 21,
			monthVideos: new Map(months.map((key) => [key, 2])),
			story: [{type: 'country', iso2: 'JP'}],
			places: new Map(months.map((key) => [key, null])),
			built: {counts: new Map(months.map((key) => [key, 400])), favorites: 143},
		}
		expect(JSON.stringify(packYear(full)).length).toBeLessThan(3500)
	})

	it('are not kept before a year has been read whole', () => {
		expect(packYear({...year, built: undefined})).toBeUndefined()
	})

	it('keep what is unknown unknown', () => {
		const partial: YearCovers = {
			picks: new Map(),
			covers: [],
			places: new Map(),
			built: {counts: new Map([[april, 198]]), favorites: 0},
		}
		const back = unpackYear(JSON.parse(JSON.stringify(packYear(partial))))
		expect(back.videos).toBeUndefined()
		expect(back.monthVideos).toBeUndefined()
		expect(back.story).toBeUndefined()
		expect(back.places.has(april)).toBe(false)
		expect(back.picks.size).toBe(0)
	})

	it('drop a year card’s cover whose month did not come back with one', () => {
		const stored = packYear(year)!
		stored.m = stored.m.map((month) => (month[0] === may ? (month.slice(0, 4) as typeof month) : month))
		expect(unpackYear(stored).covers).toEqual([april])
	})
})

describe('what is kept between visits', () => {
	it('is each account’s own', () => {
		const storage = memory()
		writeCovers(storage, 'mayank', new Map([[2024, year]]))
		expect([...storage.kept.keys()]).toEqual(['photos:covers:v2:mayank'])
		expect(readCovers(storage, 'mayank').get(2024)).toEqual(unpackYear(packYear(year)!))
		expect(readCovers(storage, 'luna').size).toBe(0)
	})

	it('holds the newest sixty years', () => {
		const storage = memory()
		writeCovers(storage, 'mayank', new Map(Array.from({length: 70}, (_, index) => [1957 + index, year])))
		const kept = readCovers(storage, 'mayank')
		expect(kept.size).toBe(60)
		expect(Math.min(...kept.keys())).toBe(1967)
	})

	it('is nothing at all when it does not read back as what was written', () => {
		expect(readCovers(memory({'photos:covers:v2:mayank': 'not json'}), 'mayank').size).toBe(0)
		expect(readCovers(memory({'photos:covers:v2:mayank': '{"v":0,"years":{}}'}), 'mayank').size).toBe(0)
		expect(readCovers(memory({'photos:covers:v2:mayank': 'null'}), 'mayank').size).toBe(0)
		expect(readCovers(undefined, 'mayank').size).toBe(0)
		// One year gone wrong costs that year only
		const storage = memory()
		writeCovers(storage, 'mayank', new Map([[2024, year]]))
		const stored = JSON.parse(storage.kept.get('photos:covers:v2:mayank')!)
		stored.years[2023] = {m: 'nonsense'}
		storage.kept.set('photos:covers:v2:mayank', JSON.stringify(stored))
		expect([...readCovers(storage, 'mayank').keys()]).toEqual([2024])
	})

	it('is cleared when there is nothing to keep, and survives storage that refuses', () => {
		const storage = memory({'photos:covers:v2:mayank': '{}'})
		writeCovers(storage, 'mayank', new Map([[2024, {...year, built: undefined}]]))
		expect(storage.kept.size).toBe(0)
		const full = {
			getItem: () => null,
			setItem: () => {
				throw new Error('QuotaExceededError')
			},
			removeItem: () => {},
		}
		expect(() => writeCovers(full, 'mayank', new Map([[2024, year]]))).not.toThrow()
		const locked = {
			getItem: () => {
				throw new Error('SecurityError')
			},
			setItem: () => {},
			removeItem: () => {},
		}
		expect(readCovers(locked, 'mayank').size).toBe(0)
	})
})
