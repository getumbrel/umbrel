// What to ask the server for so that every month of a year has a cover, in
// as few requests as the library allows. Pure: the filters each read is made
// with, and which months each read answers for.
//
// The unit of work is a year, not a card:
//
//   favourites   one list call: every favourite of the year. A month that
//                has one is settled by it, and nothing more is asked for it.
//   videos       one list call, for how many of the year's items are videos.
//   points       one fetch: every photo of the year the map has a place for,
//                with its time. Says which day of each month was the busiest,
//                which photos knew where they were, and where the year went.
//   windows      one list call for all of them: the middle of the busiest
//                day of each month the points know well, and the whole of
//                each month small enough to read whole.
//   month        one list call each: the newest of a large month the points
//                say little about (a scanner, an old camera, a year with no map).
//
// So a year a phone took is four requests however many months it has, and so
// is a year of small months with no places at all. Only a large month with
// neither a favourite nor places costs a request of its own.

import {monthKeyOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Item, ItemFilter} from '@/features/photos/hooks/use-items'

import {monthRange, yearRange, type CalendarMonth, type DateRange} from './calendar'

// A year's favourites come a page of this many at a time, two pages at most
export const FAVOURITES_PAGE = 300
export const FAVOURITES_PAGES = 2
// A year's videos, as far as this many: enough to say how many each month
// holds for all but the heaviest years, where only the year's total is known
export const VIDEOS_PAGE = 300
// The most one call for every month's busiest day brings back
export const WINDOWS_PAGE = 1000
// The newest of a month, when that is all there is to go by
export const MONTH_PAGE = 120
// A busiest day with more located photos than this is narrowed to this many
// around its middle: a wedding of nine hundred is not read whole
export const WINDOW_POINTS = 60
// A month of this many or fewer is read whole, with the busiest days of the
// others: it is no more than a busiest day brings
export const SMALL_MONTH = 60

const DAY_MS = 86_400_000

// A filter kept to some stretches of time. The stretches are cut down to the
// filter's own dates when it has any, as a list's tail is (see tailFilter).
// Undefined when nothing is left: there is nothing to ask for.
export function within(base: ItemFilter, ranges: readonly DateRange[]): ItemFilter | undefined {
	const dates = !base.dates
		? [...ranges]
		: ranges.flatMap((range) =>
				base
					.dates!.map(({from, to}) => ({from: Math.max(from, range.from), to: Math.min(to, range.to)}))
					.filter(({from, to}) => from < to),
			)
	return dates.length > 0 ? {...base, dates} : undefined
}

export const favouritesFilter = (base: ItemFilter, year: number) => within({...base, favorite: true}, [yearRange(year)])
export const videosFilter = (base: ItemFilter, year: number) => within({...base, kind: 'video'}, [yearRange(year)])
export const pointsFilter = (base: ItemFilter, year: number) => within(base, [yearRange(year)])
export const monthFilter = (base: ItemFilter, key: MonthKey) => within(base, [monthRange(key)])
export const windowsFilter = (base: ItemFilter, windows: readonly DateRange[]) => within(base, windows)

// Items by the month they were taken in
export function byMonth<T extends {takenAt: number}>(items: readonly T[]) {
	const months = new Map<MonthKey, T[]>()
	for (const item of items) {
		const key = monthKeyOf(item.takenAt)
		const month = months.get(key)
		if (month) month.push(item)
		else months.set(key, [item])
	}
	return months
}

// The times of the photos the map has a place for (all the plan needs of the points)
type PointTimes = {count: number; takenAt: ArrayLike<number>}

// Whether the points say enough about a month to find its busiest day by:
// at least eight of its photos, and at least three in ten
export const locatedWell = (located: number, count: number) => located >= Math.max(8, 0.3 * count)

// The stretch of a month to read for its cover: the busiest day among its
// located photos (the later of two as busy), or the WINDOW_POINTS around the
// middle of that day when it holds more. Closed at both ends, so that many
// of them can go in one call.
export function busiestWindow(times: readonly number[]): DateRange | undefined {
	if (times.length === 0) return undefined
	const days = new Map<number, number[]>()
	for (const time of times) {
		const day = Math.floor(time / DAY_MS)
		const taken = days.get(day)
		if (taken) taken.push(time)
		else days.set(day, [time])
	}
	let busiest = -Infinity
	for (const [day, taken] of days) {
		const most = days.get(busiest)?.length ?? 0
		if (taken.length > most || (taken.length === most && day > busiest)) busiest = day
	}
	const taken = days.get(busiest)!
	if (taken.length <= WINDOW_POINTS) return {from: busiest * DAY_MS, to: (busiest + 1) * DAY_MS}
	taken.sort((a, b) => a - b)
	const first = Math.floor(taken.length / 2) - WINDOW_POINTS / 2
	// (up to and including the last of them: the clause's end is exclusive)
	return {from: taken[first]!, to: taken[first + WINDOW_POINTS - 1]! + 1}
}

export type YearPlan = {
	// The months a favourite settles: nothing more is asked for them
	settled: MonthKey[]
	// The months read together in one call, and the stretch of each: its
	// busiest day, or all of it when it is small
	windows: Array<DateRange & {key: MonthKey}>
	// The months read on their own
	listed: MonthKey[]
}

// Which read answers for each month of a year. `favourites` are the months
// that have one; `points` are the year's located photos, or undefined when
// the map did not answer, which leaves every large month to a read of its own.
export function planYear(
	months: readonly CalendarMonth[],
	favourites: ReadonlySet<MonthKey>,
	points: PointTimes | undefined,
): YearPlan {
	const plan: YearPlan = {settled: [], windows: [], listed: []}
	const located = new Map<MonthKey, number[]>()
	if (points) {
		for (let index = 0; index < points.count; index++) {
			const time = points.takenAt[index]!
			const key = monthKeyOf(time)
			const times = located.get(key)
			if (times) times.push(time)
			else located.set(key, [time])
		}
	}
	for (const {key, count} of months) {
		if (favourites.has(key)) {
			plan.settled.push(key)
			continue
		}
		const times = located.get(key) ?? []
		const window = locatedWell(times.length, count)
			? busiestWindow(times)
			: count <= SMALL_MONTH
				? monthRange(key)
				: undefined
		if (window) plan.windows.push({key, ...window})
		else plan.listed.push(key)
	}
	return plan
}

// How many of the year's items are videos, and of each month's when the read
// brought every one of them (a heavier year only knows its total)
export function videoCounts(
	page: {items: readonly Item[]; total?: number; nextCursor?: string},
	months: readonly CalendarMonth[],
): {videos: number | undefined; byMonth: Map<MonthKey, number> | undefined} {
	// (a first page always says how many there are in all)
	const videos = page.total ?? (page.nextCursor === undefined ? page.items.length : undefined)
	if (videos === undefined || page.items.length < videos) return {videos, byMonth: undefined}
	const taken = byMonth(page.items)
	return {videos, byMonth: new Map(months.map(({key}) => [key, taken.get(key)?.length ?? 0]))}
}
