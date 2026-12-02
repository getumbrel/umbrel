import {describe, expect, it} from 'vitest'

import {
	INTENT_MS,
	INTENT_PX,
	intentReached,
	monthUnder,
	nearestMonth,
	passingOver,
	segmentLevels,
	stepMonth,
} from '@/features/photos/components/timeline-cards/skim'

// 2015 in the test library: May, June, August and December hold photos
const SPARSE = [0, 0, 0, 0, 1, 3, 0, 3, 0, 0, 0, 2]
const FULL = [42, 15, 27, 198, 8, 13, 14, 2, 18, 10, 18, 62]

describe('intentReached', () => {
	const from = {x: 100, y: 100, at: 0}
	it('takes a pointer that has moved far enough into the card', () => {
		expect(intentReached(from, {x: 100 + INTENT_PX - 1, y: 100, at: 10})).toBe(false)
		expect(intentReached(from, {x: 100 + INTENT_PX, y: 100, at: 10})).toBe(true)
		expect(intentReached(from, {x: 117, y: 117, at: 10})).toBe(true)
	})
	it('takes one that has stayed', () => {
		expect(intentReached(from, {x: 101, y: 100, at: INTENT_MS - 1})).toBe(false)
		expect(intentReached(from, {x: 101, y: 100, at: INTENT_MS})).toBe(true)
	})
})

describe('passingOver', () => {
	const from = {x: 400, y: 100, at: 0}
	it('knows a pointer on its way across the list from one that has come to a card', () => {
		// 300px in a sixth of a second, down through a card: passing
		expect(passingOver(from, {x: 402, y: 130, at: 16})).toBe(true)
		// A hand skimming a hero, quickly: a few px a frame
		expect(passingOver(from, {x: 410, y: 100, at: 16})).toBe(false)
		expect(passingOver(from, {x: 400, y: 100, at: 16})).toBe(false)
	})
	it('says nothing of two events in one instant', () => {
		expect(passingOver(from, {x: 900, y: 100, at: 0})).toBe(false)
	})
})

describe('monthUnder', () => {
	const hero = {width: 658, pad: 32}
	it('spreads the twelve months across the hero, less its padding', () => {
		expect(monthUnder({...hero, x: 32})).toBe(0)
		expect(monthUnder({...hero, x: 32 + 594 / 12 - 1})).toBe(0)
		expect(monthUnder({...hero, x: 32 + 594 / 12 + 1})).toBe(1)
		expect(monthUnder({...hero, x: 658 / 2 + 1})).toBe(6)
		expect(monthUnder({...hero, x: 658 - 33})).toBe(11)
	})
	it('gives the padding at either side to the month beside it', () => {
		expect(monthUnder({...hero, x: 0})).toBe(0)
		expect(monthUnder({...hero, x: 657})).toBe(11)
		expect(monthUnder({...hero, x: -20})).toBe(0)
	})
	it('starts at the right where the page reads right to left', () => {
		expect(monthUnder({...hero, x: 40, rtl: true})).toBe(11)
		expect(monthUnder({...hero, x: 620, rtl: true})).toBe(0)
		expect(monthUnder({...hero, x: 658 / 2 + 1, rtl: true})).toBe(5)
	})
})

describe('nearestMonth', () => {
	it('is the month itself when it holds photos', () => {
		expect(nearestMonth(FULL, 3)).toBe(3)
		expect(nearestMonth(SPARSE, 7)).toBe(7)
	})
	it('is the nearest that does when it holds none, the earlier of two as near', () => {
		expect(nearestMonth(SPARSE, 0)).toBe(4)
		expect(nearestMonth(SPARSE, 9)).toBe(7)
		expect(nearestMonth(SPARSE, 10)).toBe(11)
		expect(nearestMonth(SPARSE, 6)).toBe(5)
	})
	it('is nothing in a year with no photos', () => {
		expect(
			nearestMonth(
				Array.from({length: 12}, () => 0),
				5,
			),
		).toBeUndefined()
	})
})

describe('stepMonth', () => {
	it('steps through the months that hold photos, and stops at the ends', () => {
		expect(stepMonth(SPARSE, 4, 1)).toBe(5)
		expect(stepMonth(SPARSE, 5, 1)).toBe(7)
		expect(stepMonth(SPARSE, 7, -1)).toBe(5)
		expect(stepMonth(SPARSE, 11, 1)).toBeUndefined()
		expect(stepMonth(SPARSE, 4, -1)).toBeUndefined()
	})
	it('enters the year at its start going forward, and at its end going back', () => {
		expect(stepMonth(SPARSE, undefined, 1)).toBe(4)
		expect(stepMonth(SPARSE, undefined, -1)).toBe(11)
	})
})

describe('segmentLevels', () => {
	it('lights a month by its share of the busiest, and leaves an empty one faint', () => {
		const levels = segmentLevels(FULL)
		expect(levels).toHaveLength(12)
		expect(levels[3]).toBeCloseTo(0.6)
		expect(levels[7]).toBeGreaterThan(0.28)
		expect(levels[7]).toBeLessThan(0.3)
		expect(levels[0]).toBeGreaterThan(levels[1]!)
		expect(segmentLevels(SPARSE)[0]).toBe(0.1)
		expect(segmentLevels(SPARSE)[5]).toBeCloseTo(0.6)
	})
})
