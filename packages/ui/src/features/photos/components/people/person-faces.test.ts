import {describe, expect, test, vi} from 'vitest'

import {apart, spread} from '@/features/photos/components/people/person-faces'

// (The faces themselves are read from the library: nothing here asks for them)
vi.mock('@/trpc/trpc', () => ({trpcReact: {}}))
vi.mock('@/features/photos/hooks/use-people', () => ({PERSON_FACES_KEY: ['photos-person-faces']}))

describe('spread', () => {
	test('takes everything when there is no more than is wanted', () => {
		expect(spread(0, 5)).toEqual([])
		expect(spread(3, 5)).toEqual([0, 1, 2])
		expect(spread(5, 5)).toEqual([0, 1, 2, 3, 4])
	})
	test('reaches from the newest to the oldest, evenly', () => {
		expect(spread(240, 9)).toEqual([0, 30, 60, 90, 120, 149, 179, 209, 239])
		expect(spread(10, 4)).toEqual([0, 3, 6, 9])
	})
	test('never takes the same place twice', () => {
		for (let length = 1; length <= 60; length++) {
			for (let count = 1; count <= 9; count++) {
				const places = spread(length, count)
				expect(new Set(places).size).toBe(places.length)
				expect(places.length).toBe(Math.min(length, count))
			}
		}
	})
})

describe('apart', () => {
	test('begins at the ends, then the middle', () => {
		expect(apart(6).slice(0, 3)).toEqual([0, 5, 2])
		expect(apart(1)).toEqual([0])
		expect(apart(0)).toEqual([])
	})
	test('goes through all of them once', () => {
		for (let length = 0; length <= 12; length++) {
			expect([...apart(length)].sort((a, b) => a - b)).toEqual(Array.from({length}, (_, index) => index))
		}
	})
	test('whatever number is taken from the front, none of them stood together', () => {
		const first = apart(6).slice(0, 3)
		const together = first.filter((place) => first.some((other) => Math.abs(other - place) === 1))
		expect(together).toEqual([])
	})
})
