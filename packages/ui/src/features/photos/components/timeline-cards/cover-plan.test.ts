import {describe, expect, it} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Item} from '@/features/photos/hooks/use-items'

import {monthRange, yearRange} from './calendar'
import {
	busiestWindow,
	byMonth,
	favouritesFilter,
	locatedWell,
	monthFilter,
	planYear,
	pointsFilter,
	SMALL_MONTH,
	videoCounts,
	videosFilter,
	WINDOW_POINTS,
	windowsFilter,
	within,
} from './cover-plan'

const DAY = 86_400_000
const key = (month: number) => monthKeyFor(2024, month)
// `count` moments spread through a day of a month of 2024
const day = (month: number, date: number, count: number) =>
	Array.from({length: count}, (_, index) => Date.UTC(2024, month - 1, date, 8) + index * 60_000)
const points = (...times: number[][]) => {
	// Newest first, as the map sends them
	const takenAt = times.flat().sort((a, b) => b - a)
	return {count: takenAt.length, takenAt}
}

describe('the filters a year is read with', () => {
	it('are the year, or the month, by the calendar’s own boundaries', () => {
		expect(favouritesFilter({}, 2024)).toEqual({favorite: true, dates: [yearRange(2024)]})
		expect(videosFilter({}, 2024)).toEqual({kind: 'video', dates: [yearRange(2024)]})
		expect(pointsFilter({}, 2024)).toEqual({dates: [yearRange(2024)]})
		expect(monthFilter({}, key(4))).toEqual({dates: [monthRange(key(4))]})
	})

	it('carry a base filter along', () => {
		expect(favouritesFilter({personIds: ['dad']}, 2024)).toEqual({
			personIds: ['dad'],
			favorite: true,
			dates: [yearRange(2024)],
		})
	})

	it('are cut down to a base’s own dates, and are nothing when none are left', () => {
		const spring = {from: Date.UTC(2024, 2, 1), to: Date.UTC(2024, 5, 1)}
		expect(within({dates: [spring]}, [yearRange(2024)])).toEqual({dates: [spring]})
		expect(within({dates: [spring]}, [monthRange(key(5)), monthRange(key(6))])).toEqual({dates: [monthRange(key(5))]})
		expect(within({dates: [spring]}, [monthRange(key(9))])).toBeUndefined()
		expect(windowsFilter({}, [])).toBeUndefined()
	})
})

describe('whether the points say enough about a month', () => {
	it('takes eight located photos, and three in ten of the month', () => {
		expect(locatedWell(7, 7)).toBe(false)
		expect(locatedWell(8, 8)).toBe(true)
		expect(locatedWell(8, 26)).toBe(true)
		expect(locatedWell(8, 27)).toBe(false)
		expect(locatedWell(60, 200)).toBe(true)
		expect(locatedWell(59, 200)).toBe(false)
	})
})

describe('the stretch of a month read for its cover', () => {
	it('is the whole of its busiest day', () => {
		const window = busiestWindow([...day(4, 2, 3), ...day(4, 5, 12), ...day(4, 9, 4)])
		expect(window).toEqual({from: Date.UTC(2024, 3, 5), to: Date.UTC(2024, 3, 6)})
	})

	it('is the later of two days as busy', () => {
		expect(busiestWindow([...day(4, 2, 5), ...day(4, 9, 5)])).toEqual({
			from: Date.UTC(2024, 3, 9),
			to: Date.UTC(2024, 3, 10),
		})
	})

	it('is the sixty around the middle of a day that holds more', () => {
		// A wedding: nine hundred photos, one a minute for fifteen hours
		const wedding = day(6, 17, 900)
		const window = busiestWindow([...day(6, 3, 4), ...wedding])!
		const inside = wedding.filter((time) => time >= window.from && time < window.to)
		expect(inside).toHaveLength(WINDOW_POINTS)
		expect(inside[0]).toBe(wedding[420])
		expect(inside.at(-1)).toBe(wedding[479])
		// Closed at both ends, and inside its day
		expect(window.from).toBeGreaterThanOrEqual(Date.UTC(2024, 5, 17))
		expect(window.to).toBeLessThanOrEqual(Date.UTC(2024, 5, 18))
	})

	it('does not depend on the order the points came in', () => {
		const times = [...day(4, 2, 70), ...day(4, 5, 80)]
		expect(busiestWindow([...times].reverse())).toEqual(busiestWindow(times))
	})

	it('is nothing for no points', () => {
		expect(busiestWindow([])).toBeUndefined()
	})
})

describe('the plan for a year', () => {
	const months = [
		{key: key(12), count: 62},
		{key: key(9), count: 18},
		{key: key(6), count: 400},
		{key: key(4), count: 198},
		{key: key(2), count: 15},
	]
	const located = points(day(12, 24, 30), day(12, 25, 20), day(9, 7, 2), day(6, 10, 9), day(4, 3, 150), day(2, 11, 15))

	it('asks nothing more for a month that has a favourite', () => {
		const plan = planYear(months, new Set([key(4), key(2)]), located)
		expect(plan.settled).toEqual([key(4), key(2)])
		expect([...plan.windows.map((window) => window.key), ...plan.listed]).not.toContain(key(4))
		expect([...plan.windows.map((window) => window.key), ...plan.listed]).not.toContain(key(2))
	})

	it('reads the busiest day of each month the points know well, in one call', () => {
		const plan = planYear(months, new Set(), located)
		const window = (month: number) => plan.windows.find((entry) => entry.key === key(month))
		expect(window(12)).toEqual({key: key(12), from: Date.UTC(2024, 11, 24), to: Date.UTC(2024, 11, 25)})
		expect(window(2)).toEqual({key: key(2), from: Date.UTC(2024, 1, 11), to: Date.UTC(2024, 1, 12)})
		// April's day holds 150: the sixty around its middle
		const april = window(4)!
		expect(day(4, 3, 150).filter((time) => time >= april.from && time < april.to)).toHaveLength(WINDOW_POINTS)
	})

	it('reads a small month whole in the same call, whatever the points say of it', () => {
		// September: 18 photos, 2 of them located
		const plan = planYear(months, new Set(), located)
		expect(plan.windows.find((entry) => entry.key === key(9))).toEqual({key: key(9), ...monthRange(key(9))})
		expect(SMALL_MONTH).toBe(60)
	})

	it('reads a large month the points say little about on its own', () => {
		// June: 400 photos, 9 located
		expect(planYear(months, new Set(), located).listed).toEqual([key(6)])
	})

	it('bounds every stretch on both sides and keeps it inside its month', () => {
		for (const window of planYear(months, new Set(), located).windows) {
			const month = monthRange(window.key)
			expect(window.from).toBeGreaterThanOrEqual(month.from)
			expect(window.to).toBeLessThanOrEqual(month.to)
			expect(window.to - window.from).toBeLessThanOrEqual(31 * DAY)
		}
	})

	it('gives every month exactly one read', () => {
		const plan = planYear(months, new Set([key(12)]), located)
		const all = [...plan.settled, ...plan.windows.map((window) => window.key), ...plan.listed]
		expect(all.sort()).toEqual(months.map((month) => month.key).sort())
	})

	it('without the points, reads small months together and each large one on its own', () => {
		const plan = planYear(months, new Set([key(4)]), undefined)
		expect(plan.settled).toEqual([key(4)])
		expect(plan.windows).toEqual([
			{key: key(9), ...monthRange(key(9))},
			{key: key(2), ...monthRange(key(2))},
		])
		expect(plan.listed).toEqual([key(12), key(6)])
	})

	it('counts a photo taken late on New Year’s Eve in California with January, as the calendar does', () => {
		const january = monthKeyFor(2025, 1)
		const late = Date.UTC(2025, 0, 1, 0, 44)
		const plan = planYear(
			[{key: january, count: 100}],
			new Set(),
			points(Array.from({length: 40}, (_, index) => late + index)),
		)
		expect(plan.windows[0]).toMatchObject({key: january, from: Date.UTC(2025, 0, 1), to: Date.UTC(2025, 0, 2)})
	})
})

describe('how many of a year are videos', () => {
	const video = (id: string, month: number): Item => ({
		id,
		kind: 'video',
		takenAt: Date.UTC(2024, month - 1, 10),
		width: 1920,
		height: 1080,
		isFavorite: false,
	})
	const months = [
		{key: key(12), count: 62},
		{key: key(4), count: 198},
		{key: key(2), count: 15},
	]

	it('is the read’s total, and each month’s share when every video came with it', () => {
		const {videos, byMonth: monthly} = videoCounts(
			{items: [video('a', 12), video('b', 4), video('c', 4)], total: 3},
			months,
		)
		expect(videos).toBe(3)
		expect([...monthly!]).toEqual([
			[key(12), 1],
			[key(4), 2],
			[key(2), 0],
		])
	})

	it('is zero in every month of a year with none', () => {
		const {videos, byMonth: monthly} = videoCounts({items: [], total: 0}, months)
		expect(videos).toBe(0)
		expect([...monthly!.values()]).toEqual([0, 0, 0])
	})

	it('is only the total for a year with more videos than one read brings', () => {
		expect(videoCounts({items: [video('a', 12)], total: 812, nextCursor: 'more'}, months)).toEqual({
			videos: 812,
			byMonth: undefined,
		})
	})
})

describe('items by month', () => {
	it('follow the calendar’s months', () => {
		const taken = byMonth([
			{takenAt: Date.UTC(2024, 3, 30, 23, 59)},
			{takenAt: Date.UTC(2024, 4, 1)},
			{takenAt: Date.UTC(2024, 3, 1)},
		])
		expect([...taken.keys()]).toEqual([key(4), key(5)])
		expect(taken.get(key(4))).toHaveLength(2)
	})
})
