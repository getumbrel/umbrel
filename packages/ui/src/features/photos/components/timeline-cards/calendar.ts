// The calendar of Years and Months: every card that exists, with its count,
// from the library summary alone. Kept free of React, like rail-scale: it is
// arithmetic over the months the summary lists.
//
// Months are UTC months, as they are in the grid's headers, on the rail and
// on the server (see rail-scale.ts). Every range a cover is asked for with
// starts and ends where these months do, so a card's count and its photos
// always agree.

import {
	monthKeyFor,
	monthStartUtc,
	yearOf,
	type MonthKey,
} from '@/features/photos/components/listing/time-rail/rail-scale'

export type CalendarMonth = {key: MonthKey; count: number}
export type CalendarYear = {year: number; count: number; months: CalendarMonth[]}
// Years newest first, and each year's months newest first: only the ones that hold items
export type LibraryCalendar = {years: CalendarYear[]}

// The summary's own shape: a year and a month from 1 to 12
type SummaryMonth = {year: number; month: number; count: number}

export function calendarOf(months: readonly SummaryMonth[]): LibraryCalendar {
	// By key, so a month listed twice counts once and the order it came in is not relied on
	const counts = new Map<MonthKey, number>()
	for (const {year, month, count} of months) {
		if (!(count > 0)) continue
		const key = monthKeyFor(year, month)
		counts.set(key, (counts.get(key) ?? 0) + count)
	}
	const years: CalendarYear[] = []
	for (const key of [...counts.keys()].sort((a, b) => b - a)) {
		const year = yearOf(key)
		let open = years.at(-1)
		if (open?.year !== year) years.push((open = {year, count: 0, months: []}))
		const count = counts.get(key)!
		open.count += count
		open.months.push({key, count})
	}
	return {years}
}

// The same calendar for the same months, so everything that reads it shares
// one: the summary hands every reader the one array. And from one summary to
// the next, a year that has not changed is the same object: a card redraws
// when its own year changes, not whenever a photo lands anywhere in the library.
const calendars = new WeakMap<readonly SummaryMonth[], LibraryCalendar>()
let latest: LibraryCalendar | undefined
export function calendarFor(months: readonly SummaryMonth[]) {
	let calendar = calendars.get(months)
	if (!calendar) {
		const previous = new Map(latest?.years.map((year) => [year.year, year]))
		calendar = {
			years: calendarOf(months).years.map((year) => {
				const before = previous.get(year.year)
				return before && countsKey(before.months) === countsKey(year.months) ? before : year
			}),
		}
		calendars.set(months, calendar)
		latest = calendar
	}
	return calendar
}

export type DateRange = {from: number; to: number}

// A year and a month as the date clause of a filter has them: from the start
// of one to the start of the next
export const yearRange = (year: number): DateRange => ({
	from: monthStartUtc(monthKeyFor(year, 1)),
	to: monthStartUtc(monthKeyFor(year + 1, 1)),
})
export const monthRange = (key: MonthKey): DateRange => ({from: monthStartUtc(key), to: monthStartUtc(key + 1)})

// What a year's covers were worked out from: its months and how many each
// held. A year whose months or counts have changed since is one to read again.
export const countsKey = (months: readonly CalendarMonth[]) => months.map(({key, count}) => `${key}:${count}`).join(',')

// The middle of a year's months by size (the upper one of two): what a busy
// month is measured against
export function medianCount(months: readonly CalendarMonth[]) {
	const counts = months.map(({count}) => count).sort((a, b) => a - b)
	return counts[Math.floor(counts.length / 2)] ?? 0
}

// How many photos a year card will show once its covers are in: three (a
// hero and two more) for a year with three months or more to take them
// from, otherwise one. Known from the calendar, before any cover is, so a
// card can take its final shape from its first frame.
export const coverSlots = (months: number): 1 | 3 => (months >= 3 ? 3 : 1)
