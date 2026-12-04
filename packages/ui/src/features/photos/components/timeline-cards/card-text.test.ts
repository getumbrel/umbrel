import {describe, expect, it} from 'vitest'

import {monthNames, saysMore, yearSpan} from '@/features/photos/components/timeline-cards/card-text'

describe('monthNames', () => {
	it('names the twelve months on their own, January first', () => {
		const names = monthNames('en')
		expect(names).toHaveLength(12)
		expect(names[0]).toBe('January')
		expect(names[10]).toBe('November')
	})

	it('names a month as a heading does, not as part of a date', () => {
		// (alone, Greek gives the genitive: "of November")
		expect(monthNames('el')[10]).toBe('Νοέμβριος')
		expect(monthNames('ru')[10].toLowerCase()).toBe('ноябрь')
		expect(monthNames('pl')[10].toLowerCase()).toBe('listopad')
	})

	it('keeps the month sign where a heading writes only its number', () => {
		expect(monthNames('ja')[10]).toBe('11月')
		expect(monthNames('zh')[10]).toBe('十一月')
	})
})

describe('yearSpan', () => {
	it('writes the years a library spans as an album writes its dates', () => {
		expect(yearSpan(2026, 2011, 'en')).toBe('2011\u2009–\u20092026')
		expect(yearSpan(2026, 2026, 'en')).toBe('2026')
	})
})

describe('saysMore', () => {
	const said = {split: false, extra: undefined, language: 'en'}
	it('knows when a card has more to say than it said', () => {
		expect(saysMore({...said, split: true}, said)).toBe(true)
		expect(saysMore({...said, extra: 'Italy'}, said)).toBe(true)
		expect(saysMore(said, said)).toBe(false)
	})
	it('does not take a change in what was already said for more', () => {
		const full = {split: true, extra: 'Italy', language: 'en'}
		expect(saysMore({...full, extra: 'Italy and Japan'}, full)).toBe(false)
		expect(saysMore({...full, extra: undefined}, full)).toBe(false)
		expect(saysMore({...full, split: false}, full)).toBe(false)
	})
})
