// The words for where a year or a month went. Pure. Countries are named by
// the browser in the language of the UI, so they are translated for free;
// regions keep the atlas's own names. Several places are joined the way the
// language joins a list.

import type {TripPlace} from './places'

// Intl with a language it does not know falls back to English, as the atlas's own names do
function inLanguage<T>(language: string, make: (locale: string) => T): T {
	try {
		return make(language)
	} catch {
		return make('en')
	}
}

export function placeName(place: TripPlace, language: string): string {
	if (place.type === 'region') return place.region
	// (a code the browser has no name for comes back as the code, or is refused)
	try {
		const name = inLanguage(language, (locale) => new Intl.DisplayNames([locale], {type: 'region'})).of(place.iso2)
		if (name && name !== place.iso2) return name
	} catch {
		// Not a code at all: the atlas's own name
	}
	return place.name ?? place.iso2
}

// "Japan", "Japan and Hawaii", and for a year of three trips of a size
// "Nevada, Portugal, and Iceland" (see storyPlaces). Null when
// there are no places: a year at home has no line.
export function storyLine(places: readonly TripPlace[], language: string): string | null {
	if (places.length === 0) return null
	const names = [...new Set(places.map((place) => placeName(place, language)))]
	return inLanguage(language, (locale) => new Intl.ListFormat(locale, {style: 'long', type: 'conjunction'})).format(
		names,
	)
}
