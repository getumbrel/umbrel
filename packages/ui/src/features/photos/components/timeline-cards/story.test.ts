import {describe, expect, it} from 'vitest'

import type {TripPlace} from './places'
import {placeName, storyLine} from './story'

const japan: TripPlace = {type: 'country', iso2: 'JP'}
const portugal: TripPlace = {type: 'country', iso2: 'PT'}
const hawaii: TripPlace = {type: 'region', iso2: 'US', region: 'Hawaii'}

describe('a place’s name', () => {
	it('is the country in the language of the UI', () => {
		expect(placeName(japan, 'en')).toBe('Japan')
		expect(placeName(japan, 'de')).toBe('Japan')
		expect(placeName(japan, 'fr')).toBe('Japon')
		expect(placeName({type: 'country', iso2: 'CH'}, 'de')).toBe('Schweiz')
	})

	it('is the region’s own name, in any language', () => {
		expect(placeName(hawaii, 'en')).toBe('Hawaii')
		expect(placeName(hawaii, 'ja')).toBe('Hawaii')
	})

	it('falls back to English for a language the browser does not know', () => {
		expect(placeName(japan, 'not a language')).toBe('Japan')
	})

	it('is the atlas’s own name for a country the browser has none for', () => {
		expect(placeName({type: 'country', iso2: '', name: 'Somaliland'}, 'en')).toBe('Somaliland')
		// (a code that is well formed and unknown comes back as itself)
		expect(placeName({type: 'country', iso2: 'ZZ', name: 'Somewhere'}, 'en')).not.toBe('ZZ')
	})
})

describe('the story line', () => {
	it('is nothing for a year at home: no line, not a filler one', () => {
		expect(storyLine([], 'en')).toBeNull()
	})

	it('names one place, or joins several as the language does', () => {
		expect(storyLine([japan], 'en')).toBe('Japan')
		expect(storyLine([japan, hawaii], 'en')).toBe('Japan and Hawaii')
		expect(storyLine([hawaii, portugal, japan], 'en')).toBe('Hawaii, Portugal, and Japan')
		expect(storyLine([japan, portugal], 'de')).toBe('Japan und Portugal')
		expect(storyLine([japan, portugal], 'ja')).toBe('日本、ポルトガル')
	})

	it('keeps the order it was given (the order the trips happened in)', () => {
		expect(storyLine([portugal, japan], 'en')).toBe('Portugal and Japan')
	})

	it('never joins with a dash', () => {
		expect(storyLine([hawaii, portugal, japan], 'en')).not.toMatch(/[—–]/)
	})
})
