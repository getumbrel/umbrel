import {describe, expect, it} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'
import {
	arrivalFor,
	atOfMonth,
	formatAt,
	levelDepth,
	levelSearch,
	monthOfAt,
	parseAt,
	parseLevel,
	type Calendar,
} from '@/features/photos/components/timeline-cards/level'
import type {LevelTravel} from '@/features/photos/components/timeline-cards/use-level'

const calendar: Calendar = {
	years: [
		{
			year: 2026,
			count: 3,
			months: [
				{key: monthKeyFor(2026, 11), count: 2},
				{key: monthKeyFor(2026, 8), count: 1},
			],
		},
		{year: 2024, count: 5, months: [{key: monthKeyFor(2024, 4), count: 5}]},
	],
}

describe('the level in the address', () => {
	it('reads a level, and ignores anything else', () => {
		expect(parseLevel('years')).toBe('years')
		expect(parseLevel('days')).toBe('days')
		expect(parseLevel('weeks')).toBeUndefined()
		expect(parseLevel(null)).toBeUndefined()
	})

	it('reads a year or a month, and ignores anything else', () => {
		expect(parseAt('2024')).toEqual({year: 2024})
		expect(parseAt('2024-08')).toEqual({year: 2024, month: 8})
		for (const bad of ['2024-13', '2024-00', '2024-8', '24', 'august', '', null]) expect(parseAt(bad)).toBeUndefined()
	})

	it('writes them back as it read them', () => {
		for (const at of ['2024', '2024-08', '0987-01']) expect(formatAt(parseAt(at)!)).toBe(at)
		expect(atOfMonth(monthKeyFor(2024, 8))).toEqual({year: 2024, month: 8})
		expect(atOfMonth(monthKeyFor(2014, 1))).toEqual({year: 2014, month: 1})
	})

	it('names a level in the query, and leaves the rest of it alone', () => {
		expect(levelSearch('', 'months', {year: 2024})).toBe('?view=months&at=2024')
		expect(levelSearch('?view=years', 'days', {year: 2024, month: 8})).toBe('?view=days&at=2024-08')
		expect(levelSearch('?dialog=photos-item&photos-item-id=abc&view=days&at=2024-08')).toBe(
			'?dialog=photos-item&photos-item-id=abc',
		)
		expect(levelSearch('?view=days&at=2024-08')).toBe('')
		expect(levelSearch(new URLSearchParams('q=dog'), 'years')).toBe('?q=dog&view=years')
	})

	it('knows which way is in', () => {
		expect(levelDepth('years')).toBeLessThan(levelDepth('months'))
		expect(levelDepth('months')).toBeLessThan(levelDepth('days'))
	})
})

describe('monthOfAt', () => {
	it('is the month named, or a year’s newest', () => {
		expect(monthOfAt(calendar, {year: 2026, month: 8})).toBe(monthKeyFor(2026, 8))
		expect(monthOfAt(calendar, {year: 2026})).toBe(monthKeyFor(2026, 11))
	})
	it('is the nearest month the library holds when it holds nothing there', () => {
		expect(monthOfAt(calendar, {year: 2026, month: 9})).toBe(monthKeyFor(2026, 8))
		expect(monthOfAt(calendar, {year: 2025})).toBe(monthKeyFor(2026, 8))
		expect(monthOfAt(calendar, {year: 1990, month: 1})).toBe(monthKeyFor(2024, 4))
		expect(monthOfAt({years: []}, {year: 2024})).toBeUndefined()
	})
})

describe('arrivalFor', () => {
	const travel = (over: Partial<LevelTravel> = {}): LevelTravel => ({
		focus: null,
		anchor: null,
		origin: null,
		memory: {},
		entries: new Map(),
		grids: new Map(),
		...over,
	})
	const august = monthKeyFor(2024, 8)
	const base = {at: undefined, calendar, entry: undefined, popped: false}

	it('opens at the top with nothing to go on', () => {
		expect(arrivalFor({...base, level: 'years', travel: travel()})).toEqual({})
	})

	it('opens a level chosen from the bar on the time the one left was showing', () => {
		const from = travel({anchor: {level: 'years', focus: {month: august}, from: 'days'}})
		expect(arrivalFor({...base, level: 'years', travel: from})).toEqual({month: august, whole: false})
		// … once: the next arrival is not it again
		expect(from.anchor).toBeNull()
	})

	it('opens Months on the whole year when it is come to from Years', () => {
		const from = travel({anchor: {level: 'months', focus: {month: august}, from: 'years'}})
		expect(arrivalFor({...base, level: 'months', travel: from})).toEqual({month: august, whole: true})
	})

	it('puts a level back exactly as it was left when it is come back to at the same time', () => {
		const years = travel({
			anchor: {level: 'years', focus: {month: august}, from: 'days'},
			memory: {years: {month: monthKeyFor(2024, 12), scrollTop: 2400}},
		})
		expect(arrivalFor({...base, level: 'years', travel: years})).toEqual({restore: 2400, month: august})
		const months = travel({
			anchor: {level: 'months', focus: {month: august}, from: 'days'},
			memory: {months: {month: monthKeyFor(2024, 9), scrollTop: 900}},
		})
		expect(arrivalFor({...base, level: 'months', travel: months})).toEqual({month: august, whole: false})
		const days = travel({
			anchor: {level: 'days', focus: {month: august}, from: 'months'},
			memory: {days: {month: august, fraction: 0.4, exact: {scrollTop: 8127, shape: 'as it was'}}},
		})
		expect(arrivalFor({...base, level: 'days', travel: days})).toEqual({
			month: august,
			fraction: 0.4,
			exact: {scrollTop: 8127, shape: 'as it was'},
		})
		// … and at the start of the month, when it is come back to at another time
		const moved = travel({
			anchor: {level: 'days', focus: {month: august}, from: 'months'},
			memory: {days: {month: monthKeyFor(2024, 4), fraction: 0.4, exact: {scrollTop: 8127, shape: 'as it was'}}},
		})
		expect(arrivalFor({...base, level: 'days', travel: moved})).toEqual({month: august, fraction: 0})
	})

	it('ignores a choice made for another level', () => {
		const other = travel({anchor: {level: 'months', focus: {month: august}, from: 'days'}})
		expect(arrivalFor({...base, level: 'years', travel: other})).toEqual({})
	})

	it('opens on what the address names', () => {
		expect(arrivalFor({...base, level: 'days', at: {year: 2024, month: 4}, travel: travel()})).toEqual({
			month: monthKeyFor(2024, 4),
			whole: false,
		})
		expect(arrivalFor({...base, level: 'months', at: {year: 2026}, travel: travel()})).toEqual({
			month: monthKeyFor(2026, 11),
			whole: true,
		})
		// Before the calendar is read, the month as it is named
		expect(
			arrivalFor({...base, calendar: undefined, level: 'days', at: {year: 2025, month: 2}, travel: travel()}),
		).toEqual({month: monthKeyFor(2025, 2), whole: false})
	})

	it('puts the cards back where Back left them', () => {
		expect(arrivalFor({...base, level: 'years', entry: 1200, popped: true, travel: travel()})).toEqual({
			restore: 1200,
			month: undefined,
		})
		// … even an entry that names a year: it was scrolled since it was opened
		expect(
			arrivalFor({...base, level: 'months', at: {year: 2026}, entry: 300, popped: true, travel: travel()}),
		).toEqual({restore: 300, month: monthKeyFor(2026, 11)})
		// Opened anew, the address wins over what the entry once was
		expect(
			arrivalFor({...base, level: 'months', at: {year: 2026}, entry: 300, popped: false, travel: travel()}),
		).toEqual({month: monthKeyFor(2026, 11), whole: true})
	})

	it('puts the grid back where Back or Forward left it, and a grid opened anew on its month', () => {
		const april = monthKeyFor(2024, 4)
		const grid = {month: april, fraction: 0.6, exact: {scrollTop: 24_778, shape: 'as it was'}}
		const at = {year: 2024, month: 4}
		expect(arrivalFor({...base, level: 'days', at, grid, popped: true, travel: travel()})).toEqual(grid)
		expect(arrivalFor({...base, level: 'days', at, grid, popped: false, travel: travel()})).toEqual({
			month: april,
			whole: false,
		})
	})
})
