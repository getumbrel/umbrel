// Pure math for the skim: a pointer moved across a year's hero picks a month,
// and the hero shows that month's photo. Kept free of React and of the DOM.

// The twelve months of a year, January first: how many items each holds (0
// for a month with none, which the skim cannot land on)
export type YearMonths = readonly number[]

// The skim answers a pointer that has really come to the card: one that has
// moved this far inside it, or stayed this long after its first move. A
// pointer crossing a corner on its way somewhere else is neither.
export const INTENT_PX = 24
export const INTENT_MS = 80

export function intentReached(from: {x: number; y: number; at: number}, to: {x: number; y: number; at: number}) {
	return Math.hypot(to.x - from.x, to.y - from.y) >= INTENT_PX || to.at - from.at >= INTENT_MS
}

// … and one that is not merely passing over it: a pointer on its way down the
// list to something else crosses every card between, far more than 24px of
// each. Moving faster than this (px a second) it has not come to anything
// yet, and its coming is counted from where it slows.
export const PASSING_PX_PER_S = 900

export function passingOver(from: {x: number; y: number; at: number}, to: {x: number; y: number; at: number}) {
	const elapsed = to.at - from.at
	// (Two events in one instant say nothing of speed)
	if (!(elapsed > 0)) return false
	return (Math.hypot(to.x - from.x, to.y - from.y) / elapsed) * 1000 > PASSING_PX_PER_S
}

// The calendar month under a point `x` px along a hero `width` wide. The
// twelve are spread over the hero less `pad` at each side (where its bar of
// segments is drawn), January at the inline start: the left, or the right
// where the page reads right to left.
export function monthUnder({x, width, pad, rtl = false}: {x: number; width: number; pad: number; rtl?: boolean}) {
	const span = Math.max(1, width - pad * 2)
	const along = Math.min(11, Math.max(0, Math.floor(((x - pad) / span) * 12)))
	return rtl ? 11 - along : along
}

// The month the skim shows for the one under the pointer: itself if it holds
// photos, else the nearest that does (the earlier of two as near). Undefined
// for a year with none at all.
export function nearestMonth(months: YearMonths, month: number): number | undefined {
	let best: number | undefined
	for (let index = 0; index < 12; index++) {
		if (!((months[index] ?? 0) > 0)) continue
		if (best === undefined || Math.abs(index - month) < Math.abs(best - month)) best = index
	}
	return best
}

// The next month with photos one way or the other, for the arrow keys.
// From nothing, the keys enter the year at its start or its end. Undefined
// when there is none further that way.
export function stepMonth(months: YearMonths, from: number | undefined, by: 1 | -1): number | undefined {
	for (let index = from === undefined ? (by > 0 ? 0 : 11) : from + by; index >= 0 && index < 12; index += by) {
		if ((months[index] ?? 0) > 0) return index
	}
	return undefined
}

// How bright each month's segment is: a month with photos by its share of
// the year's busiest, an empty one faint. The bar is a quiet picture of when
// the year happened before it is anything else.
const SEGMENT = {empty: 0.1, least: 0.28, most: 0.6}
export function segmentLevels(months: YearMonths): number[] {
	const busiest = Math.max(1, ...months)
	return Array.from({length: 12}, (_, index) => {
		const count = months[index] ?? 0
		if (!(count > 0)) return SEGMENT.empty
		return SEGMENT.least + (SEGMENT.most - SEGMENT.least) * Math.min(1, count / busiest)
	})
}
