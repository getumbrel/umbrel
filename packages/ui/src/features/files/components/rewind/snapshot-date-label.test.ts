import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {
	getDayStarts,
	getSnapshotStickerLabel,
	getTimelineMarks,
} from '@/features/files/components/rewind/snapshot-date-label'

vi.mock('@/utils/i18n', () => ({t: (key: string) => key}))

// Local times throughout, so the days fall the same in any time zone
const at = (month: number, day: number, hour = 9, year = 2026) => new Date(year, month - 1, day, hour).getTime()

// Monday, December 7, 2026, at noon
const NOW = at(12, 7, 12)
const backups = [
	{id: 'a', time: at(10, 20)},
	{id: 'b', time: at(11, 2)},
	{id: 'c', time: at(11, 2, 15)},
	{id: 'd', time: at(11, 20)},
	{id: 'e', time: at(12, 3)},
	{id: 'f', time: at(12, 6)},
	{id: 'g', time: at(12, 6, 15)},
	{id: 'h', time: at(12, 7, 8)},
	{id: 'current', time: NOW},
]

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(NOW)
})
afterEach(() => vi.useRealTimers())

describe('getTimelineMarks', () => {
	it('names where a month and a day begin, and leaves the rest of a day unnamed', () => {
		const marks = getTimelineMarks(backups, 'en')
		expect(marks.map((mark) => mark.label)).toEqual([
			'Oct',
			'Nov',
			undefined,
			'20',
			// Within the last week a day goes by its name, even the first of its month
			'Thu',
			'rewind.yesterday',
			undefined,
			'rewind.today',
			'rewind.now',
		])
	})

	it('sets backups of one day close, days apart, and months further apart', () => {
		const marks = getTimelineMarks(backups, 'en')
		expect(marks.map((mark) => mark.gap)).toEqual([1, 3, 1, 2, 2, 3, 1, 3, 3])
	})

	it('names the year of a month that is not in this one', () => {
		const marks = getTimelineMarks([{id: 'old', time: at(12, 30, 9, 2025)}, ...backups], 'en')
		expect(marks[0].label).toBe('Dec 2025')
	})
})

describe('getDayStarts', () => {
	it('finds the first backup of each day, and now', () => {
		expect(getDayStarts(backups)).toEqual([0, 1, 3, 4, 5, 7, 8])
	})
})

describe('getSnapshotStickerLabel', () => {
	it('gives the first backup of a day its date and the later ones their time', () => {
		expect(getSnapshotStickerLabel(5, backups, 'en')).toBe('Dec 6')
		expect(getSnapshotStickerLabel(6, backups, 'en')).toBe('3:00 PM')
		expect(getSnapshotStickerLabel(8, backups, 'en')).toBe('rewind.now')
	})
})
