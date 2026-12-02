import {describe, expect, it} from 'vitest'

import {HEADER_HEIGHT} from '@/features/photos/components/listing/timeline-rows'
import {
	cardsToDraw,
	heroWidth,
	monthAtMiddle,
	monthAtTop,
	monthNeighbor,
	monthRect,
	monthScrollTop,
	monthsLayout,
	monthsVisible,
	placeAfter,
	sectionNamedAt,
	sectionScrollTop,
	thumbSizeForSlot,
	yearAtMiddle,
	yearAtTop,
	yearNeighbor,
	yearRect,
	yearScrollTop,
	yearsLayout,
	yearsVisible,
} from '@/features/photos/components/timeline-cards/card-rows'

// The boxes Photos' listing really has (measured in the app): the width cards
// are laid out in, the box's height, and how far its content starts under the bar
const BOXES = {
	'desktop 1440': {width: 976, height: 832, inset: 94, landing: 64},
	'desktop 1280': {width: 816, height: 732, inset: 94, landing: 64},
	'desktop 1024': {width: 580, height: 632, inset: 94, landing: 64},
	'tablet on its side': {width: 736, height: 752, inset: 94, landing: 64},
	'tablet upright': {width: 690, height: 1132, inset: 54, landing: 54},
	phone: {width: 366, height: 747, inset: 54, landing: 54},
	'phone on its side': {width: 714, height: 367, inset: 54, landing: 54},
} as const
const box = (name: keyof typeof BOXES) => ({...BOXES[name], trailing: 90})

describe('yearsLayout', () => {
	const years = (name: keyof typeof BOXES, count = 14) => yearsLayout({...box(name), count})

	it('draws a hero with highlights where the box is wide', () => {
		expect(years('desktop 1440')).toMatchObject({mode: 'wide', columns: 1, card: {width: 976, height: 312}, radius: 24})
		expect(years('desktop 1280')).toMatchObject({mode: 'wide', card: {width: 816, height: 261}})
		expect(years('tablet on its side')).toMatchObject({mode: 'wide', card: {width: 736, height: 236}})
	})

	it('draws a hero alone, twice as wide as tall, in a narrower box', () => {
		expect(years('desktop 1024')).toMatchObject({mode: 'plain', columns: 1, card: {width: 580, height: 290}})
		expect(years('tablet upright')).toMatchObject({mode: 'plain', card: {width: 690, height: 345}})
	})

	it('draws a 4:3 hero on a phone', () => {
		expect(years('phone')).toMatchObject({
			mode: 'phone',
			columns: 1,
			card: {width: 366, height: 275},
			radius: 20,
			gap: 12,
		})
	})

	it('puts two across in a box too short for one', () => {
		const layout = years('phone on its side')
		expect(layout).toMatchObject({mode: 'pair', columns: 2, card: {width: 351, height: 190}})
		expect(yearRect(layout, 1)).toMatchObject({x: 363, y: 54})
		expect(yearRect(layout, 2)).toMatchObject({x: 0, y: 54 + 190 + 12})
	})

	it('is as tall as its cards, the room above the first and the room after the last', () => {
		const layout = years('desktop 1440', 3)
		expect(layout.total).toBe(94 + 3 * 312 + 2 * 20 + 90)
		expect(years('desktop 1440', 0).total).toBe(94 + 90)
	})

	it('splits a wide card between its hero and its highlights', () => {
		expect(heroWidth(976)).toBe(658)
	})
})

describe('years: what is on screen, and where a year lands', () => {
	const layout = yearsLayout({...box('desktop 1440'), count: 14})

	it('mounts the cards near the screen, as one run', () => {
		expect(yearsVisible(layout, 0, 832, 0)).toEqual({start: 0, end: 2})
		expect(yearsVisible(layout, 0, 832, 832)).toEqual({start: 0, end: 4})
		expect(yearsVisible(layout, 2400, 832, 0)).toEqual({start: 7, end: 9})
		expect(yearsVisible(yearsLayout({...box('desktop 1440'), count: 0}), 0, 832, 832)).toEqual({start: 0, end: -1})
	})

	it('lands the newest year at the top, and any other first under the pinned bar', () => {
		expect(yearScrollTop(layout, 0, 832)).toBe(0)
		expect(yearScrollTop(layout, 3, 832)).toBe(yearRect(layout, 3).y - 64)
		// The last cannot be scrolled that far up
		expect(yearScrollTop(layout, 13, 832)).toBe(layout.total - 832)
	})

	it('names the card the eye is on, and finds it again where it landed', () => {
		expect(yearAtTop(layout, 0)).toBe(0)
		for (const index of [1, 4, 9]) expect(yearAtTop(layout, yearScrollTop(layout, index, 832))).toBe(index)
		// A card more than half under the bar is no longer the one
		expect(yearAtTop(layout, yearScrollTop(layout, 4, 832) + 170)).toBe(5)
	})

	it('names the card at the middle of the screen, whose covers are read first', () => {
		expect(yearAtMiddle(layout, 0, 832)).toBe(0)
		for (const index of [3, 8]) {
			const rect = yearRect(layout, index)
			expect(yearAtMiddle(layout, rect.y + rect.height / 2 - 416, 832)).toBe(index)
		}
		expect(yearAtMiddle(layout, layout.total, 832)).toBe(13)
		expect(yearAtMiddle(yearsLayout({...box('desktop 1440'), count: 0}), 0, 832)).toBeUndefined()
	})

	it('moves the focus a card at a time, and a row at a time across a pair', () => {
		expect(yearNeighbor(layout, 0, 'up')).toBeUndefined()
		expect(yearNeighbor(layout, 0, 'down')).toBe(1)
		expect(yearNeighbor(layout, 13, 'down')).toBeUndefined()
		expect(yearNeighbor(layout, 5, 'last')).toBe(13)
		const pair = yearsLayout({...box('phone on its side'), count: 5})
		expect(yearNeighbor(pair, 1, 'down')).toBe(3)
		expect(yearNeighbor(pair, 3, 'down')).toBe(4)
		expect(yearNeighbor(pair, 4, 'up')).toBe(2)
	})
})

describe('monthsLayout', () => {
	const years = [
		{year: 2026, months: 11},
		{year: 2025, months: 12},
		{year: 2024, months: 2},
		{year: 2023, months: 1},
	]
	const months = (name: keyof typeof BOXES) => monthsLayout({...box(name), handoff: 8, years})

	it('lays three across where the box is wide, two where it is not', () => {
		expect(months('desktop 1440')).toMatchObject({columns: 3, compact: false, gap: 12, radius: 18})
		expect(months('desktop 1440').card).toEqual({width: (976 - 24) / 3, height: 204})
		expect(months('desktop 1280').card.height).toBe(170)
		expect(months('tablet on its side').columns).toBe(3)
		expect(months('desktop 1024')).toMatchObject({columns: 2, card: {width: 284, height: 183}})
		expect(months('tablet upright')).toMatchObject({columns: 2, card: {width: 339, height: 218}})
	})

	it('lays a phone two square cards across', () => {
		expect(months('phone')).toMatchObject({
			columns: 2,
			compact: true,
			gap: 8,
			radius: 14,
			card: {width: 179, height: 179},
		})
	})

	it('adds a column in a box too short for the cards it would have', () => {
		expect(months('phone on its side')).toMatchObject({columns: 3, card: {width: 230, height: 148}})
	})

	it('starts every year on a new row under its own header, the first under the bar', () => {
		const layout = months('desktop 1440')
		expect(layout.sections.map(({year, start, count}) => ({year, start, count}))).toEqual([
			{year: 2026, start: 0, count: 11},
			{year: 2025, start: 11, count: 12},
			{year: 2024, start: 23, count: 2},
			{year: 2023, start: 25, count: 1},
		])
		// The first year's header row is the band just under the bar
		expect(layout.sections[0]!.top).toBe(94 - HEADER_HEIGHT)
		expect(monthRect(layout, 0)).toMatchObject({x: 0, y: 94})
		// 2026 has four rows (11 months, three across); 2025 starts under them
		const rows = 4 * 204 + 3 * 12
		expect(layout.sections[1]!.top).toBe(94 + rows + 14)
		expect(monthRect(layout, 11).y).toBe(layout.sections[1]!.top + HEADER_HEIGHT)
		expect(monthRect(layout, 10)).toMatchObject({x: 1 * (layout.card.width + 12), y: 94 + 3 * (204 + 12)})
		expect(layout.count).toBe(26)
	})

	it('skips a year with no months, and is only its margins with none at all', () => {
		expect(monthsLayout({...box('phone'), handoff: -2, years: [{year: 2026, months: 0}]}).sections).toEqual([])
		expect(monthsLayout({...box('phone'), handoff: -2, years: []}).total).toBe(54 + 90)
	})
})

describe('months: what is on screen, and where a month lands', () => {
	const years = [
		{year: 2026, months: 11},
		{year: 2025, months: 12},
		{year: 2024, months: 2},
		{year: 2023, months: 1},
	]
	const layout = monthsLayout({...box('desktop 1440'), handoff: 8, years})

	it('names the row at the middle of the screen, whose covers are read first', () => {
		// (three across: each row starts three cards on)
		expect(monthAtMiddle(layout, 0, 832)).toBe(3)
		for (const index of [6, 11, 14, 23, 25]) {
			const rect = monthRect(layout, index)
			expect(monthAtMiddle(layout, rect.y + rect.height / 2 - 416, 832)).toBe(
				index - ((index - layout.sections.findLast((section) => section.start <= index)!.start) % 3),
			)
		}
		expect(monthAtMiddle(monthsLayout({...box('desktop 1440'), handoff: 8, years: []}), 0, 832)).toBeUndefined()
	})

	it('mounts whole rows near the screen, as one run', () => {
		expect(monthsVisible(layout, 0, 832, 0)).toEqual({start: 0, end: 10})
		const next = layout.sections[1]!.top
		// Scrolled to 2025's header, 2026's last row is gone; a little short of it, it is not
		expect(monthsVisible(layout, next, 832, 0).start).toBe(11)
		expect(monthsVisible(layout, next - 30, 832, 0).start).toBe(9)
		expect(monthsVisible(layout, layout.total - 832, 832, 0).end).toBe(25)
		for (let top = 0; top < layout.total; top += 97) {
			const {start, end} = monthsVisible(layout, top, 832, 100)
			expect(end).toBeGreaterThanOrEqual(start)
			// Every card that shows any of itself is in the run
			for (let index = 0; index < layout.count; index++) {
				const rect = monthRect(layout, index)
				if (rect.y + rect.height > top && rect.y < top + 832) {
					expect(index).toBeGreaterThanOrEqual(start)
					expect(index).toBeLessThanOrEqual(end)
				}
			}
		}
	})

	it('lands the newest year at the top, and another with its title handed to the bar', () => {
		expect(sectionScrollTop(layout, 0, 832)).toBe(0)
		const top = sectionScrollTop(layout, 1, 832)
		expect(top).toBe(layout.sections[1]!.top - 8 + 1)
		expect(layout.sections[sectionNamedAt(layout, top)]!.year).toBe(2025)
		expect(layout.sections[sectionNamedAt(layout, top - 2)]!.year).toBe(2026)
		expect(layout.sections[sectionNamedAt(layout, 0)]!.year).toBe(2026)
	})

	it('lands a month with its row first under the pinned bar', () => {
		// The first row of a year lands as the year does
		expect(monthScrollTop(layout, 12, 832)).toBe(sectionScrollTop(layout, 1, 832))
		expect(monthScrollTop(layout, 2, 832)).toBe(0)
		// November 2026 is in the newest year's fourth row
		expect(monthScrollTop(layout, 10, 832)).toBe(monthRect(layout, 9).y - 64)
	})

	it('names the first month of the row the eye is on, and finds it again where it landed', () => {
		expect(monthAtTop(layout, 0)).toBe(0)
		expect(monthAtTop(layout, monthScrollTop(layout, 7, 832))).toBe(6)
		expect(monthAtTop(layout, monthScrollTop(layout, 14, 832))).toBe(14)
		expect(monthAtTop(layout, sectionScrollTop(layout, 1, 832))).toBe(11)
		expect(monthAtTop(layout, layout.total)).toBe(25)
	})

	it('moves the focus in two dimensions, across the years', () => {
		expect(monthNeighbor(layout, 0, 'previous')).toBeUndefined()
		expect(monthNeighbor(layout, 0, 'next')).toBe(1)
		expect(monthNeighbor(layout, 1, 'down')).toBe(4)
		expect(monthNeighbor(layout, 4, 'up')).toBe(1)
		// From the short last row of 2026 down into 2025, keeping the column
		expect(monthNeighbor(layout, 10, 'down')).toBe(12)
		// … and from 2026's third row, third column, to the last card of its short fourth
		expect(monthNeighbor(layout, 8, 'down')).toBe(10)
		// Up from 2025's first row into 2026's last, to the nearest column it has
		expect(monthNeighbor(layout, 13, 'up')).toBe(10)
		expect(monthNeighbor(layout, 11, 'up')).toBe(9)
		expect(monthNeighbor(layout, 25, 'down')).toBeUndefined()
		expect(monthNeighbor(layout, 2, 'up')).toBeUndefined()
		expect(monthNeighbor(layout, 7, 'first')).toBe(0)
		expect(monthNeighbor(layout, 7, 'last')).toBe(25)
	})
})

describe('thumbSizeForSlot', () => {
	it('asks for the smallest rendition that covers the slot', () => {
		// A year's hero on a desktop, at one and two device px a px
		expect(thumbSizeForSlot(658, 312, 3 / 2)).toBe(512)
		expect(thumbSizeForSlot(1316, 624, 3 / 2)).toBe(1280)
		// A highlight and a month's card at two
		expect(thumbSizeForSlot(626, 308, 3 / 2)).toBe(512)
		expect(thumbSizeForSlot(634, 408, 3 / 2)).toBe(512)
		// A phone's square month card at three: within a tenth of the 512
		expect(thumbSizeForSlot(537, 537, 3 / 2)).toBe(512)
		// A portrait photo in a wide slot is cut to its width
		expect(thumbSizeForSlot(634, 408, 2 / 3)).toBe(1280)
		expect(thumbSizeForSlot(180, 120, 3 / 2)).toBe(192)
	})
})

describe('cardsToDraw', () => {
	it('draws the run near the screen, and the card in focus wherever it is', () => {
		expect(cardsToDraw({start: 2, end: 5}, undefined, 14)).toEqual([2, 3, 4, 5])
		expect(cardsToDraw({start: 2, end: 5}, 4, 14)).toEqual([2, 3, 4, 5])
		expect(cardsToDraw({start: 2, end: 5}, 12, 14)).toEqual([2, 3, 4, 5, 12])
		expect(cardsToDraw({start: 0, end: -1}, undefined, 14)).toEqual([])
	})

	it('never draws a card the list no longer has', () => {
		// The library lost its last year with the end of the list on screen:
		// the run is still the one worked out for fourteen cards
		expect(cardsToDraw({start: 9, end: 13}, undefined, 13)).toEqual([9, 10, 11, 12])
		expect(cardsToDraw({start: 9, end: 13}, 13, 13)).toEqual([9, 10, 11, 12])
		expect(cardsToDraw({start: 3, end: 4}, 2, 2)).toEqual([])
		expect(cardsToDraw({start: 0, end: 4}, undefined, 0)).toEqual([])
	})
})

describe('placeAfter', () => {
	it('follows a card to where its year now comes', () => {
		// A newer year joined the list above it
		expect(placeAfter(1, [2025, 2024, 2023], [2026, 2025, 2024, 2023])).toBe(2)
		expect(placeAfter(0, [2025, 2024], [2025, 2024])).toBe(0)
	})

	it('falls to the card that took its place when its year has gone', () => {
		expect(placeAfter(1, [2025, 2024, 2023], [2025, 2023])).toBe(1)
		expect(placeAfter(2, [2025, 2024, 2023], [2025, 2024])).toBe(1)
		expect(placeAfter(0, [2025], [])).toBeUndefined()
	})
})
