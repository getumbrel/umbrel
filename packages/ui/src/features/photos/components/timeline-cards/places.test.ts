import {describe, expect, it, vi} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'

import {cellOf, createNamer, locatedBy, monthPlace, placeKey, placesOf, storyPlaces, type Located} from './places'

// A small world: where each place is, and what the atlas says of it
const WORLD = {
	sanFrancisco: {at: [37.77, -122.42], is: {iso2: 'US', region: 'California'}},
	tahoe: {at: [39.1, -120.03], is: {iso2: 'US', region: 'Nevada'}},
	maui: {at: [20.8, -156.33], is: {iso2: 'US', region: 'Hawaii'}},
	kyoto: {at: [35.01, 135.77], is: {iso2: 'JP', region: 'Kyoto'}},
	osaka: {at: [34.69, 135.5], is: {iso2: 'JP', region: 'Osaka'}},
	lisbon: {at: [38.72, -9.14], is: {iso2: 'PT', region: 'Lisboa'}},
	ocean: {at: [0, -140], is: {iso2: ''}},
} satisfies Record<string, {at: [number, number]; is: Located}>
type Where = keyof typeof WORLD

const nameOf = (lat: number, lng: number) =>
	Object.values(WORLD).find(({at}) => cellOf(at[0], at[1]) === cellOf(lat, lng))?.is

// `count` photos at a place, one a minute from a day of 2024
type Visit = [where: Where, month: number, date: number, count: number]
function pointsOf(visits: Visit[]) {
	const rows = visits.flatMap(([where, month, date, count]) =>
		Array.from({length: count}, (_, index) => ({
			lat: WORLD[where].at[0],
			lng: WORLD[where].at[1],
			takenAt: Date.UTC(2024, month - 1, date, 9) + index * 60_000,
		})),
	)
	rows.sort((a, b) => b.takenAt - a.takenAt)
	return {
		count: rows.length,
		lat: rows.map((row) => row.lat),
		lng: rows.map((row) => row.lng),
		takenAt: rows.map((row) => row.takenAt),
	}
}
const places = (visits: Visit[]) => placesOf(pointsOf(visits), nameOf)
const names = (visits: Visit[]) => storyPlaces(places(visits)).map(placeKey)

// A year at home in San Francisco: something every month
const home: Visit[] = Array.from({length: 12}, (_, index) => ['sanFrancisco', index + 1, 12, 6] as Visit)

describe('home', () => {
	it('is the country and region seen in the most months, not the one with the most photos', () => {
		// Three weeks in Japan hold more photos than the whole year at home
		const found = places([...home, ['kyoto', 4, 2, 300]])
		expect(found.home).toEqual({iso2: 'US', region: 'California'})
		expect(found.located).toBe(372)
	})

	it('is nowhere for a year with no places', () => {
		expect(places([])).toEqual({located: 0, trips: []})
		expect(places([['ocean', 5, 1, 40]]).trips).toEqual([])
	})
})

describe('a trip', () => {
	it('is a country abroad, by the country and never its towns', () => {
		expect(names([...home, ['kyoto', 4, 2, 100], ['osaka', 4, 5, 40]])).toEqual(['c:JP'])
		expect(places([...home, ['kyoto', 4, 2, 100], ['osaka', 4, 5, 40]]).trips[0]!.count).toBe(140)
	})

	it('is another region of the country that is home', () => {
		expect(names([...home, ['maui', 12, 27, 40]])).toEqual(['r:US:Hawaii'])
	})

	it('is never home itself', () => {
		expect(names(home)).toEqual([])
		expect(names([...home, ['sanFrancisco', 7, 4, 200]])).toEqual([])
	})

	it('needs eight photos', () => {
		expect(names([...home, ['lisbon', 5, 20, 7]])).toEqual([])
		expect(names([...home, ['lisbon', 5, 20, 8]])).toEqual(['c:PT'])
	})

	it('needs three in a hundred of the year’s located photos', () => {
		const busy: Visit[] = Array.from({length: 12}, (_, index) => ['sanFrancisco', index + 1, 12, 80] as Visit)
		// 960 at home: twenty is under 3% of the year, forty is over
		expect(names([...busy, ['lisbon', 5, 20, 20]])).toEqual([])
		expect(names([...busy, ['lisbon', 5, 20, 40]])).toEqual(['c:PT'])
	})

	it('has most of its photos inside one month, or two running: that is what tells it from a place gone to all year', () => {
		// The cabin: five photos a month, every month
		const cabin: Visit[] = Array.from({length: 12}, (_, index) => ['tahoe', index + 1, 20, 5] as Visit)
		expect(names([...home, ...cabin])).toEqual([])
		// A ski week that ran from January into February
		expect(names([...home, ['tahoe', 1, 28, 20], ['tahoe', 2, 1, 15], ['tahoe', 8, 9, 10]])).toEqual(['r:US:Nevada'])
		// The same photos scattered over the year are not a trip
		expect(names([...home, ['tahoe', 1, 28, 15], ['tahoe', 5, 1, 15], ['tahoe', 10, 9, 15]])).toEqual([])
	})
})

describe('the places a year is told by', () => {
	const year: Visit[] = [
		...home,
		['tahoe', 1, 14, 28],
		['lisbon', 5, 20, 55],
		['kyoto', 4, 2, 180],
		['maui', 12, 27, 40],
	]

	it('are its two largest trips, in the order they happened', () => {
		expect(places(year).trips.map(({place}) => placeKey(place))).toEqual(['c:JP', 'c:PT', 'r:US:Hawaii', 'r:US:Nevada'])
		expect(names(year)).toEqual(['c:JP', 'c:PT'])
		expect(names([...home, ['maui', 2, 1, 50], ['kyoto', 10, 2, 180]])).toEqual(['r:US:Hawaii', 'c:JP'])
	})

	it('and a third when it was as much of the year as they were', () => {
		// Three trips of a size: none of them is an afterthought
		expect(names([...home, ['tahoe', 1, 14, 40], ['lisbon', 5, 20, 55], ['kyoto', 9, 2, 60]])).toEqual([
			'r:US:Nevada',
			'c:PT',
			'c:JP',
		])
		// … and never a fourth
		expect(
			names([...home, ['tahoe', 1, 14, 50], ['lisbon', 5, 20, 55], ['kyoto', 9, 2, 60], ['maui', 12, 27, 52]]),
		).toHaveLength(3)
	})

	it('do not depend on the order the points came in', () => {
		const points = pointsOf(year)
		const reversed = {
			count: points.count,
			lat: [...points.lat].reverse(),
			lng: [...points.lng].reverse(),
			takenAt: [...points.takenAt].reverse(),
		}
		expect(placesOf(reversed, nameOf)).toEqual(placesOf(points, nameOf))
	})
})

describe('where a month went', () => {
	const found = places([...home, ['kyoto', 4, 2, 180], ['lisbon', 5, 20, 12]])
	const april = monthKeyFor(2024, 4)
	const may = monthKeyFor(2024, 5)

	it('is the trip that made most of it', () => {
		expect(monthPlace(found, april, 198)).toEqual({type: 'country', iso2: 'JP'})
	})

	it('is nowhere when the trip was half of the month or less, counting the photos with no place', () => {
		expect(monthPlace(found, may, 18)).toEqual({type: 'country', iso2: 'PT'})
		expect(monthPlace(found, may, 24)).toBeNull()
		expect(monthPlace(found, may, 75)).toBeNull()
	})

	it('is nowhere for a month at home', () => {
		expect(monthPlace(found, monthKeyFor(2024, 8), 6)).toBeNull()
	})
})

describe('naming points', () => {
	it('asks the atlas once for each cell, however many points fall in it, by the middle of the cell', async () => {
		const locate = vi.fn((lat: number, lng: number) => nameOf(lat, lng) ?? {iso2: ''})
		const namer = createNamer(locate)
		await namer.name(pointsOf([...home, ['kyoto', 4, 2, 180]]))
		expect(locate).toHaveBeenCalledTimes(2)
		expect(locate).toHaveBeenCalledWith(37.8, -122.4)
		expect(namer.of(37.77, -122.42)).toEqual({iso2: 'US', region: 'California'})
		expect(namer.of(51.5, 0)).toBeUndefined()
		// … and never again in the session
		await namer.name(
			pointsOf([
				['kyoto', 4, 3, 10],
				['maui', 12, 27, 5],
			]),
		)
		expect(locate).toHaveBeenCalledTimes(3)
		expect(namer.size).toBe(3)
	})

	it('gives the page a frame back every eight milliseconds of naming', async () => {
		// A traveller: a thousand cells, each a millisecond of atlas
		let clock = 0
		const locate = () => {
			clock += 1
			return {iso2: 'US'}
		}
		const pause = vi.fn(async () => undefined)
		const namer = createNamer(locate, {now: () => clock, pause})
		const lat = Array.from({length: 1000}, (_, index) => index / 10 - 50)
		await namer.name({count: 1000, lat, lng: lat.map(() => 0), takenAt: lat.map(() => 0)})
		expect(namer.size).toBe(1000)
		expect(pause).toHaveBeenCalledTimes(124)
	})
})

describe('the atlas’s answer', () => {
	it('is a country by its code, with its region', () => {
		expect(locatedBy({iso2: 'US', country: 'United States of America', region: 'Hawaii'})).toEqual({
			iso2: 'US',
			country: 'United States of America',
			region: 'Hawaii',
		})
	})

	it('is the country the point is inside, not the one of the nearest town, where the atlas draws it without a code', () => {
		// Chamonix: inside France, whose outline has no code; the nearest town is over the border
		expect(locatedBy({iso2: 'CH', country: 'France', region: 'Valais'}).iso2).toBe('FR')
		expect(locatedBy({iso2: '', country: 'Norway'})).toEqual({iso2: 'NO', country: 'Norway'})
	})

	it('is nowhere on the open sea', () => {
		expect(locatedBy({iso2: '', country: ''})).toEqual({iso2: ''})
	})
})
