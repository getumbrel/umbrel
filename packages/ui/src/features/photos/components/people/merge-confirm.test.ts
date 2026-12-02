import {describe, expect, test} from 'vitest'

import {
	answerMerge,
	confirmMerge,
	facesShown,
	namesToKeep,
	orderParties,
} from '@/features/photos/components/people/merge-confirm'

const person = (id: string, name?: string, count = 1) => ({id, name, count})

describe('orderParties', () => {
	test('a name outranks none, then whoever is in more photos', () => {
		const people = [
			person('a', undefined, 90),
			person('b', 'Maya', 3),
			person('c', undefined, 12),
			person('d', 'Mom', 8),
		]
		expect(orderParties(people).map(({id}) => id)).toEqual(['d', 'b', 'a', 'c'])
	})

	test('a name of nothing but spaces is no name', () => {
		expect(orderParties([person('a', '  ', 2), person('b', undefined, 5)]).map(({id}) => id)).toEqual(['b', 'a'])
	})
})

describe('namesToKeep', () => {
	test('nothing to choose where nobody or only one of them is named', () => {
		expect(namesToKeep([person('a'), person('b')])).toEqual([])
		expect(namesToKeep([person('a'), person('b', 'Maya')])).toEqual([{id: 'b', name: 'Maya'}])
	})

	test('each name once, the one in most photos first', () => {
		const people = [person('a', 'Mom', 4), person('b', 'Maya', 13), person('c'), person('d', 'Dad', 9)]
		expect(namesToKeep(people)).toEqual([
			{id: 'b', name: 'Maya'},
			{id: 'd', name: 'Dad'},
			{id: 'a', name: 'Mom'},
		])
	})

	test('the same name twice is one name, kept by whoever is in more photos', () => {
		const people = [person('a', 'maya ', 2), person('b', 'Maya', 13), person('c', 'Mom', 5)]
		expect(namesToKeep(people)).toEqual([
			{id: 'b', name: 'Maya'},
			{id: 'c', name: 'Mom'},
		])
	})
})

describe('facesShown', () => {
	test('everyone while they fit', () => {
		expect(facesShown(1, 7)).toEqual({faces: 1, more: 0})
		expect(facesShown(7, 7)).toEqual({faces: 7, more: 0})
	})

	test('then a number in the last place, never for one person', () => {
		expect(facesShown(8, 7)).toEqual({faces: 6, more: 2})
		expect(facesShown(29, 7)).toEqual({faces: 6, more: 23})
		expect(facesShown(29, 5)).toEqual({faces: 4, more: 25})
	})
})

describe('confirmMerge', () => {
	test('a question asked over another answers the first no', async () => {
		const first = confirmMerge({people: [person('a'), person('b')]})
		const second = confirmMerge({people: [person('c'), person('d')]})
		expect(await first).toBe(null)
		// An answer to a question no longer asked changes nothing
		answerMerge({people: []}, 'x')
		let answered = false
		void second.then(() => (answered = true))
		await Promise.resolve()
		expect(answered).toBe(false)
	})
})
