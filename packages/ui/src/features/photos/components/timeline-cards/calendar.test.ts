import {describe, expect, it} from 'vitest'

import {monthKeyFor, monthStartUtc} from '@/features/photos/components/listing/time-rail/rail-scale'

import {calendarFor, calendarOf, countsKey, coverSlots, medianCount, monthRange, yearRange} from './calendar'

describe('the calendar', () => {
	it('is every year that holds items, newest first, each with its months and its total', () => {
		const calendar = calendarOf([
			{year: 2026, month: 11, count: 58},
			{year: 2026, month: 8, count: 198},
			{year: 2024, month: 4, count: 198},
			{year: 2015, month: 6, count: 3},
		])
		expect(calendar.years).toEqual([
			{
				year: 2026,
				count: 256,
				months: [
					{key: monthKeyFor(2026, 11), count: 58},
					{key: monthKeyFor(2026, 8), count: 198},
				],
			},
			{year: 2024, count: 198, months: [{key: monthKeyFor(2024, 4), count: 198}]},
			{year: 2015, count: 3, months: [{key: monthKeyFor(2015, 6), count: 3}]},
		])
	})

	it('has no card for a year or a month with nothing in it', () => {
		// 2025 is not listed at all; March 2024 is listed empty (an optimistic delete can leave one)
		const calendar = calendarOf([
			{year: 2026, month: 1, count: 4},
			{year: 2024, month: 3, count: 0},
			{year: 2024, month: 2, count: 7},
		])
		expect(calendar.years.map(({year}) => year)).toEqual([2026, 2024])
		expect(calendar.years[1]!.months).toEqual([{key: monthKeyFor(2024, 2), count: 7}])
		expect(calendarOf([]).years).toEqual([])
	})

	it('does not rely on the order the summary lists months in, and counts a month listed twice once', () => {
		const calendar = calendarOf([
			{year: 2019, month: 2, count: 1},
			{year: 2021, month: 9, count: 1},
			{year: 2019, month: 7, count: 60},
			{year: 2019, month: 2, count: 2},
		])
		expect(calendar.years.map(({year}) => year)).toEqual([2021, 2019])
		expect(calendar.years[1]).toEqual({
			year: 2019,
			count: 63,
			months: [
				{key: monthKeyFor(2019, 7), count: 60},
				{key: monthKeyFor(2019, 2), count: 3},
			],
		})
	})

	it('lays out fifty years in one pass', () => {
		const months = Array.from({length: 600}, (_, index) => ({
			year: 1977 + Math.floor(index / 12),
			month: (index % 12) + 1,
			count: index + 1,
		}))
		const calendar = calendarOf(months)
		expect(calendar.years).toHaveLength(50)
		expect(calendar.years[0]!.year).toBe(2026)
		expect(calendar.years.at(-1)!.months.at(-1)).toEqual({key: monthKeyFor(1977, 1), count: 1})
		expect(calendar.years.reduce((sum, year) => sum + year.count, 0)).toBe((600 * 601) / 2)
	})

	it('is one calendar for one summary, however many cards read it', () => {
		const months = [{year: 2026, month: 11, count: 58}]
		expect(calendarFor(months)).toBe(calendarFor(months))
		expect(calendarFor([...months])).not.toBe(calendarFor(months))
		expect(calendarFor([...months])).toEqual(calendarFor(months))
	})

	it('hands a year that has not changed over as it was, from one summary to the next', () => {
		const before = calendarFor([
			{year: 2026, month: 11, count: 58},
			{year: 2025, month: 7, count: 107},
			{year: 2024, month: 4, count: 198},
		])
		// An upload lands in November 2026, and a new month appears in 2024
		const after = calendarFor([
			{year: 2026, month: 11, count: 59},
			{year: 2025, month: 7, count: 107},
			{year: 2024, month: 5, count: 1},
			{year: 2024, month: 4, count: 198},
		])
		expect(after.years[0]).not.toBe(before.years[0])
		expect(after.years[0]!.count).toBe(59)
		expect(after.years[1]).toBe(before.years[1])
		expect(after.years[2]).not.toBe(before.years[2])
		expect(after.years[2]!.months).toHaveLength(2)
	})
})

describe('the ranges covers are asked for with', () => {
	it('start and end where the UTC months do, so a count and its photos agree', () => {
		expect(yearRange(2024)).toEqual({from: Date.UTC(2024, 0, 1), to: Date.UTC(2025, 0, 1)})
		const december = monthKeyFor(2024, 12)
		expect(monthRange(december)).toEqual({from: Date.UTC(2024, 11, 1), to: Date.UTC(2025, 0, 1)})
		expect(monthRange(december).to).toBe(monthStartUtc(december + 1))
		// A year is exactly its twelve months, end to end
		const months = Array.from({length: 12}, (_, index) => monthRange(monthKeyFor(2024, index + 1)))
		expect(months[0]!.from).toBe(yearRange(2024).from)
		expect(months.at(-1)!.to).toBe(yearRange(2024).to)
		for (let index = 1; index < 12; index++) expect(months[index]!.from).toBe(months[index - 1]!.to)
	})

	it('put a New Year’s Eve photo taken in California in January, as the summary does', () => {
		// 31 December 2024, 16:44 at -08:00
		const taken = Date.UTC(2025, 0, 1, 0, 44)
		const {from, to} = monthRange(monthKeyFor(2025, 1))
		expect(taken >= from && taken < to).toBe(true)
		expect(taken < yearRange(2024).to).toBe(false)
	})
})

describe('what a year’s covers are checked against', () => {
	const months = [
		{key: monthKeyFor(2026, 11), count: 58},
		{key: monthKeyFor(2026, 8), count: 198},
	]

	it('changes when a count does, or a month comes or goes, and not otherwise', () => {
		const key = countsKey(months)
		expect(countsKey(months.map((month) => ({...month})))).toBe(key)
		expect(countsKey([{...months[0]!, count: 59}, months[1]!])).not.toBe(key)
		expect(countsKey([months[0]!])).not.toBe(key)
		expect(countsKey([...months, {key: monthKeyFor(2026, 7), count: 1}])).not.toBe(key)
	})

	it('measures a busy month against the middle one (the upper of two)', () => {
		expect(medianCount([])).toBe(0)
		expect(medianCount(months)).toBe(198)
		expect(medianCount([...months, {key: 0, count: 3}])).toBe(58)
	})
})

describe('how many photos a year card shows', () => {
	it('is three when there are three months to take them from, otherwise one', () => {
		expect([0, 1, 2, 3, 4, 12].map(coverSlots)).toEqual([1, 1, 1, 3, 3, 3])
	})
})
