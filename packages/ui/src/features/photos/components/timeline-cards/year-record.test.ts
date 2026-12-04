import {describe, expect, it} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'

import type {CoverPick} from './cover-score'
import type {YearCovers} from './cover-store'
import {recordOf} from './year-record'

const april = monthKeyFor(2024, 4)
const may = monthKeyFor(2024, 5)
const june = monthKeyFor(2024, 6)
const calendar = {
	year: 2024,
	count: 219,
	months: [
		{key: june, count: 13},
		{key: may, count: 8},
		{key: april, count: 198},
	],
}
const pick = (id: string): CoverPick => ({
	cover: {id, kind: 'photo', takenAt: 0, width: 4, height: 3, tint: 0x6a7a5a, isFavorite: false},
	score: 500,
})
const covers: YearCovers & {settled: boolean} = {
	picks: new Map([
		[april, {...pick('april'), more: [pick('next')]}],
		[may, {...pick('may'), more: []}],
	]),
	covers: [april, may],
	videos: 21,
	monthVideos: new Map([
		[june, 0],
		[may, 1],
		[april, 20],
	]),
	story: [
		{type: 'country', iso2: 'JP'},
		{type: 'region', iso2: 'US', region: 'Hawaii'},
	],
	places: new Map([
		[may, null],
		[april, {type: 'country', iso2: 'JP'}],
	]),
	settled: true,
}

describe('a year as its cards read it', () => {
	it('is the calendar alone before anything else is known: every card, with its count', () => {
		expect(recordOf(2024, calendar, undefined, 'en')).toEqual({
			year: 2024,
			count: 219,
			months: [
				{key: june, count: 13},
				{key: may, count: 8},
				{key: april, count: 198},
			],
			covers: [],
			settled: false,
		})
	})

	it('is an empty year while the calendar is not in, or does not have it', () => {
		expect(recordOf(2016, undefined, undefined, 'en')).toEqual({
			year: 2016,
			count: 0,
			months: [],
			covers: [],
			settled: false,
		})
	})

	it('lays what is known of the covers over the calendar, and puts places into words', () => {
		const record = recordOf(2024, calendar, covers, 'en')
		expect(record).toMatchObject({
			count: 219,
			videos: 21,
			story: 'Japan and Hawaii',
			covers: [april, may],
			settled: true,
		})
		expect(record.months).toEqual([
			// June's cover and place are not known yet: undefined, which is not "nowhere"
			{key: june, count: 13, cover: undefined, place: undefined, videos: 0},
			{key: may, count: 8, cover: pick('may').cover, place: null, videos: 1},
			{key: april, count: 198, cover: pick('april').cover, place: 'Japan', videos: 20},
		])
		expect(recordOf(2024, calendar, covers, 'de').story).toBe('Japan und Hawaii')
	})

	it('says null, not nothing, for a year known to have no story', () => {
		expect(recordOf(2024, calendar, {...covers, story: []}, 'en').story).toBeNull()
		expect(recordOf(2024, calendar, {...covers, story: undefined}, 'en').story).toBeUndefined()
	})

	it('takes its counts from the calendar, which is live, and never shows more videos than items', () => {
		// A delete has taken April down to 12 since the covers were read
		const now = {year: 2024, count: 33, months: [calendar.months[0]!, calendar.months[1]!, {key: april, count: 12}]}
		const record = recordOf(2024, now, covers, 'en')
		expect(record.count).toBe(33)
		expect(record.videos).toBe(21)
		expect(record.months[2]).toMatchObject({count: 12, videos: 12})
	})

	it('shows no cover for a month that is no longer there', () => {
		const now = {year: 2024, count: 21, months: [calendar.months[0]!, calendar.months[1]!]}
		const record = recordOf(2024, now, covers, 'en')
		expect(record.covers).toEqual([may])
		expect(record.months.map((month) => month.key)).toEqual([june, may])
	})
})
