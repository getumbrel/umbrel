// Pure logic for the Library's level: Years, Months or Days, as the address
// says it and as it is remembered. Kept free of React.
//
// The address names the level only where something was opened: `?view=months
// &at=2024` is a year's card opened as its months, `?view=days&at=2024-08` a
// month opened as its photos. Such an entry is a place to come back to (Back
// from it returns to the cards, a reload lands on it again). With no `view`
// the level is the one last chosen from the bar, which is remembered.

import {monthKeyFor, yearOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Level} from '@/features/photos/components/timeline-cards/types'
import type {LevelTravel} from '@/features/photos/components/timeline-cards/use-level'

export const LEVELS = ['years', 'months', 'days'] as const satisfies readonly Level[]
// As the bar offers them: the grid first, as Photos opens, then further out
export const LEVELS_OFFERED = ['days', 'months', 'years'] as const satisfies readonly Level[]
export const DEFAULT_LEVEL: Level = 'days'
export const LEVEL_PARAM = 'view'
export const AT_PARAM = 'at'
export const LEVEL_STORAGE_KEY = 'photos:library-level'

// Days is the deepest: going toward it is going in
export const levelDepth = (level: Level) => LEVELS.indexOf(level)

export function parseLevel(value: string | null | undefined): Level | undefined {
	return LEVELS.find((level) => level === value)
}

// A year, or a month of one (1 to 12)
export type At = {year: number; month?: number}

export function parseAt(value: string | null | undefined): At | undefined {
	const match = /^(\d{4})(?:-(\d{2}))?$/.exec(value ?? '')
	if (!match) return undefined
	const year = Number(match[1])
	if (match[2] === undefined) return {year}
	const month = Number(match[2])
	return month >= 1 && month <= 12 ? {year, month} : undefined
}

export const formatAt = ({year, month}: At) =>
	month === undefined
		? String(year).padStart(4, '0')
		: `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}`

export const atOfMonth = (key: MonthKey): At => ({
	year: Math.floor(key / 12),
	month: key - Math.floor(key / 12) * 12 + 1,
})

// The query string for a level, with whatever else the address carries (a
// dialog, a search handed over) left as it is. No level means the remembered
// one: a clean address.
export function levelSearch(search: string | URLSearchParams, level?: Level, at?: At) {
	const next = new URLSearchParams(search)
	next.delete(LEVEL_PARAM)
	next.delete(AT_PARAM)
	if (level) {
		next.set(LEVEL_PARAM, level)
		if (at) next.set(AT_PARAM, formatAt(at))
	}
	const query = next.toString()
	return query ? `?${query}` : ''
}

// The calendar the levels are drawn from: every year that holds items,
// newest first, and its months, newest first
export type Calendar = {
	years: readonly {year: number; count: number; months: readonly {key: MonthKey; count: number}[]}[]
}

// The month an `at` lands on: itself, or for a year its newest month. When
// the library holds nothing there, the nearest month it does hold: an address
// can outlive the photos it named.
export function monthOfAt(calendar: Calendar, at: At): MonthKey | undefined {
	const months = calendar.years.flatMap((year) => year.months.map((month) => month.key))
	if (months.length === 0) return undefined
	const year = calendar.years.find((candidate) => candidate.year === at.year)
	if (at.month === undefined && year?.months[0]) return year.months[0].key
	const wanted = at.month === undefined ? monthKeyFor(at.year, 12) : monthKeyFor(at.year, at.month)
	return months.reduce((best, key) => (Math.abs(key - wanted) < Math.abs(best - wanted) ? key : best))
}

// How a card view is told to open
export type Arrive = {
	// Exactly where it was scrolled to before (Back, or the same time come back to)
	restore?: number
	// … or on a time: the month to land on
	month?: MonthKey
	// (Months: land on that month's year as a whole, its title handed to the bar)
	whole?: boolean
	// The month the level that was left had been opened on, when this one is
	// come back to as it was: the card that was opened, to come back into
	back?: MonthKey
	// The card landed on takes the keyboard's focus
	focus?: boolean
}

// How a level is told to open, by what brought the eye to it:
// - chosen from the bar: on the time the level left was showing; exactly as
//   it was itself left, when that was at the same time
// - come back to with Back: exactly as it was left
// - opened by its address (a card, a link, a reload): on the year or month
//   the address names
// - otherwise at its top
export type Arrival = Arrive & {fraction?: number; exact?: {scrollTop: number; shape: string}}
export function arrivalFor({
	level,
	at,
	calendar,
	travel,
	entry,
	grid,
	popped,
}: {
	level: Level
	at: At | undefined
	calendar: Calendar | undefined
	travel: LevelTravel
	// This history entry's memory of the level: where its cards were scrolled
	// to, or where its grid was
	entry: number | undefined
	grid?: {month: MonthKey; fraction?: number; exact?: {scrollTop: number; shape: string}}
	popped: boolean
}): Arrival {
	const anchor = travel.anchor?.level === level ? travel.anchor : null
	travel.anchor = null
	if (anchor) {
		const {month} = anchor.focus
		const left = travel.memory[level]
		const same = left !== undefined && (level === 'years' ? yearOf(left.month) === yearOf(month) : left.month === month)
		if (level === 'days') return same ? {month, fraction: left.fraction, exact: left.exact} : {month, fraction: 0}
		if (same && left.scrollTop !== undefined) return {restore: left.scrollTop, month}
		return {month, whole: level === 'months' && anchor.from === 'years'}
	}
	const named = at ? (calendar ? monthOfAt(calendar, at) : monthKeyFor(at.year, at.month ?? 12)) : undefined
	if (level !== 'days' && entry !== undefined && (popped || !at)) return {restore: entry, month: named}
	// The grid come back to with Back or Forward: where it was left
	if (level === 'days' && grid && popped) return {month: grid.month, fraction: grid.fraction, exact: grid.exact}
	if (named !== undefined) return {month: named, whole: at?.month === undefined}
	return {}
}
