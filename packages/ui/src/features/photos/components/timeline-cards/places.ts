// Where a year went, from the map's points for it. Pure: the atlas comes in
// as a function, and nothing here reads the network.
//
// The atlas is coarse. Its towns are the nearest of seven thousand, within a
// hundred and eighty kilometres: southern Iceland is "Selfoss", Maui is
// "Wailuku". Its countries and regions are right. So a place here is a
// country, or a region of the country that is home, and never a town.
//
// A year is told apart by its trips. Home is where the year was spent: the
// country seen in the most of its months, and the region of that country
// seen in the most. A trip is anywhere else that held enough of the year's
// photos, most of them taken within a month or two running: that last test
// is what tells a trip from a place gone to all year.

import {monthKeyOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'

// What the atlas says of a point: its country (by code, and by the atlas's
// own name for the few it has no code for; neither on the open sea), and the
// region of the nearest town when one is within reach
export type Located = {iso2: string; country?: string; region?: string}
export type Locate = (lat: number, lng: number) => Located

// The countries the atlas draws without a code (Natural Earth leaves a few
// out). Without this a point in one of them takes the code of its nearest
// town, which near a border is a town across it: Chamonix came out Swiss.
const CODELESS: Record<string, string> = {France: 'FR', Norway: 'NO', Taiwan: 'TW', Kosovo: 'XK'}

// What the atlas's own answer for a point (see locate in map/atlas.ts) says of it here
export const locatedBy = ({iso2, country, region}: {iso2: string; country: string; region?: string}): Located => ({
	iso2: CODELESS[country] ?? iso2,
	...(country ? {country} : {}),
	...(region ? {region} : {}),
})

// A place a card can name: a country (`name` is the atlas's, for when the
// browser has none for the code), or a region of one
export type TripPlace = {type: 'country'; iso2: string; name?: string} | {type: 'region'; iso2: string; region: string}

// A country is its code, or its name when it has no code
const countryKey = ({iso2, country}: Located) => iso2 || country || ''
export const placeKey = (place: TripPlace) =>
	place.type === 'country' ? `c:${place.iso2 || place.name}` : `r:${place.iso2}:${place.region}`

// ── Cells ─────────────────────────────────────────────────────────────────

// Points are named a cell at a time: a tenth of a degree each way, about ten
// kilometres. A whole library is a few dozen cells, where naming every point
// would be seconds of work (the atlas is a scan of every town it has).
const CELLS_PER_DEGREE = 10
export const cellOf = (lat: number, lng: number) =>
	`${Math.round(lat * CELLS_PER_DEGREE)},${Math.round(lng * CELLS_PER_DEGREE)}`
// The middle of a cell: what it is named by, whichever of its points came first
const cellCentre = (cell: string) => cell.split(',').map((part) => Number(part) / CELLS_PER_DEGREE) as [number, number]

type Points = {count: number; lat: ArrayLike<number>; lng: ArrayLike<number>; takenAt: ArrayLike<number>}

// How long naming may hold the main thread at a time
const SLICE_MS = 8

// Names cells with the atlas, each one once for the session. A traveller's
// thousand cells are named a slice at a time, so no frame waits on them.
export function createNamer(
	locate: Locate,
	{now = () => performance.now(), pause = () => new Promise<void>((resolve) => setTimeout(resolve))} = {},
) {
	const names = new Map<string, Located>()
	return {
		// Resolves once every cell these points fall in has its name
		async name(points: Points) {
			let started = now()
			for (let index = 0; index < points.count; index++) {
				const cell = cellOf(points.lat[index]!, points.lng[index]!)
				if (names.has(cell)) continue
				if (now() - started >= SLICE_MS) {
					await pause()
					started = now()
				}
				names.set(cell, locate(...cellCentre(cell)))
			}
		},
		of: (lat: number, lng: number) => names.get(cellOf(lat, lng)),
		get size() {
			return names.size
		},
	}
}

// ── Trips ─────────────────────────────────────────────────────────────────

type Tally = {
	place: TripPlace
	count: number
	// When its first photo was taken
	first: number
	// How many of its photos each month holds
	months: Map<MonthKey, number>
}

export type Trip = {place: TripPlace; count: number; first: number; months: ReadonlyMap<MonthKey, number>}

export type YearPlaces = {
	// How many of the year's photos have a place
	located: number
	// Where the year was spent, when anything says
	home?: {iso2: string; region?: string}
	// Everywhere else that counts as a trip, the largest first
	trips: Trip[]
}

// A trip is at least this many photos, and at least this share of the year's located ones …
const TRIP_MIN = 8
const TRIP_SHARE = 0.03
// … with this much of it inside one month, or two running
const TRIP_PACKED = 0.6

// The most a month and the one after it hold of a place, as a share of all of it
function packed({months, count}: Tally) {
	let most = 0
	for (const [key, taken] of months) most = Math.max(most, taken + (months.get(key + 1) ?? 0))
	return most / count
}

const byText = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0)
// Seen in more months first, then holding more photos, then by name: an
// order that does not depend on the one the points came in
const mostLivedIn = (a: Tally, b: Tally) =>
	b.months.size - a.months.size || b.count - a.count || byText(placeKey(a.place), placeKey(b.place))

export function placesOf(points: Points, nameOf: (lat: number, lng: number) => Located | undefined): YearPlaces {
	const countries = new Map<string, Tally>()
	const regions = new Map<string, Tally>()
	const add = (tallies: Map<string, Tally>, place: TripPlace, time: number) => {
		const key = placeKey(place)
		let tally = tallies.get(key)
		if (!tally) tallies.set(key, (tally = {place, count: 0, first: time, months: new Map()}))
		tally.count++
		tally.first = Math.min(tally.first, time)
		const month = monthKeyOf(time)
		tally.months.set(month, (tally.months.get(month) ?? 0) + 1)
	}
	for (let index = 0; index < points.count; index++) {
		const named = nameOf(points.lat[index]!, points.lng[index]!)
		const country = named && countryKey(named)
		if (!named || !country) continue
		const time = points.takenAt[index]!
		add(countries, {type: 'country', iso2: named.iso2, ...(named.country ? {name: named.country} : {})}, time)
		if (named.region) add(regions, {type: 'region', iso2: country, region: named.region}, time)
	}
	const [homeCountry] = [...countries.values()].sort(mostLivedIn)
	if (!homeCountry) return {located: points.count, trips: []}
	const iso2 = placeKey(homeCountry.place).slice(2)
	const [homeRegion] = [...regions.values()].filter(({place}) => place.iso2 === iso2).sort(mostLivedIn)
	const enough = Math.max(TRIP_MIN, Math.round(points.count * TRIP_SHARE))
	const trips = [
		// Abroad, a trip is a country …
		...[...countries.values()].filter((country) => country !== homeCountry),
		// … at home, it is another region of it
		...[...regions.values()].filter((region) => region.place.iso2 === iso2 && region !== homeRegion),
	]
		.filter((tally) => tally.count >= enough && packed(tally) >= TRIP_PACKED)
		.sort((a, b) => b.count - a.count || a.first - b.first || byText(placeKey(a.place), placeKey(b.place)))
	return {
		located: points.count,
		home: {iso2, region: homeRegion?.place.type === 'region' ? homeRegion.place.region : undefined},
		trips,
	}
}

// How many places a year is told by: two, which read as a line about the
// year ("Japan and Portugal"), and a third only when it is as much of the
// year as they are, at least this share of the three together. Three names
// with a smaller one tacked on read as a list of everywhere it went.
const STORY_PLACES = 2
const STORY_THIRD_SHARE = 0.25

// What made the year different: its largest trips, in the order they
// happened. Empty for a year at home, which has no line: nothing is said
// where there is nothing to say.
export function storyPlaces({trips}: YearPlaces): TripPlace[] {
	const told = trips.slice(0, STORY_PLACES)
	const third = trips[STORY_PLACES]
	const together = told.reduce((sum, trip) => sum + trip.count, third?.count ?? 0)
	if (third && third.count >= together * STORY_THIRD_SHARE) told.push(third)
	return told.sort((a, b) => a.first - b.first).map(({place}) => place)
}

// Where a month went, when a trip made most of it: more than half of all
// the month holds (not of its located photos alone) was taken there
export function monthPlace({trips}: YearPlaces, key: MonthKey, count: number): TripPlace | null {
	let best: Trip | undefined
	for (const trip of trips) {
		if ((trip.months.get(key) ?? 0) > (best?.months.get(key) ?? 0)) best = trip
	}
	return best && best.months.get(key)! > count / 2 ? best.place : null
}
