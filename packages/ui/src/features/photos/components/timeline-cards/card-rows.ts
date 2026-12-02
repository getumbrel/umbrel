// Pure layout for the Library's Years and Months: where every card sits, for
// the whole library, from the calendar and the size of the box alone. Kept
// free of React and of the DOM, like timeline-rows: a view is the right
// height before a single cover has loaded, it can be put where it should be
// scrolled to before it is painted, and what is mounted is two lookups away
// from a scroll position however many years there are.
//
// A layout follows the box it is drawn in (its content width and how much of
// its height the eye can see), never the window: Photos lives in a sheet,
// which stops growing long before a wide screen does, and a phone on its
// side is wide and very short.

import {HEADER_HEIGHT} from '@/features/photos/components/listing/timeline-rows'

export type CardRect = {x: number; y: number; width: number; height: number}

export type CardBox = {
	// The width cards are laid out in: the box less its gutters
	width: number
	// The box's height, and how much of its top is under the bar at rest:
	// where the first card starts
	height: number
	inset: number
	// Where what has scrolled up under the bar is whole again: as far under
	// the pinned bar as the first card is under the bar at rest. A card that
	// is landed on is put here.
	landing: number
	// Room after the last card (the dock the listing runs beneath)
	trailing: number
}

// ── Years ─────────────────────────────────────────────────────────────────

// How a year's card is drawn:
// - wide: a hero and, where the year has the covers for them, two highlights
//   stacked beside it
// - plain: a hero alone, twice as wide as tall
// - phone: a hero alone, 4:3
// - pair: two heroes across, for a box too short for one card at any of those
//   shapes (a phone on its side)
export type YearsMode = 'wide' | 'plain' | 'phone' | 'pair'

export type YearsLayout = {
	mode: YearsMode
	columns: number
	count: number
	card: {width: number; height: number}
	// Between rows, and between the two cards of a pair
	gap: number
	radius: number
	inset: number
	landing: number
	// The whole scroll height, trailing room included
	total: number
}

const WIDE_FROM = 720
const PLAIN_FROM = 480
// A card taller than this share of what the eye can see is too tall for it
const YEAR_MAX_SHARE = 0.62
// … and from this width two fit across instead
const PAIR_FROM = 640
const PAIR_GAP = 12
const PAIR_ASPECT = 1.85
// The hero's share of a wide card, to its highlights' one: see heroWidth
export const HERO_SHARE = 2.1
export const SEAM = 4

export function yearsLayout({width, height, inset, landing, trailing, count}: CardBox & {count: number}): YearsLayout {
	const mode: YearsMode = width >= WIDE_FROM ? 'wide' : width >= PLAIN_FROM ? 'plain' : 'phone'
	const cardHeight =
		mode === 'wide' ? Math.round(width * 0.32) : mode === 'plain' ? Math.round(width / 2) : Math.round(width * 0.75)
	const cap = Math.round(Math.max(0, height - inset) * YEAR_MAX_SHARE)
	const build = (mode: YearsMode, columns: number, card: {width: number; height: number}): YearsLayout => {
		const small = mode === 'phone' || mode === 'pair'
		const gap = small ? 12 : 20
		const rows = Math.ceil(count / columns)
		return {
			mode,
			columns,
			count,
			card,
			gap,
			// (The album cards' corners, a little tighter on a phone's smaller card)
			radius: small ? 20 : 24,
			inset,
			landing,
			total: inset + rows * card.height + Math.max(0, rows - 1) * gap + trailing,
		}
	}
	if (cap > 0 && cardHeight > cap) {
		if (width >= PAIR_FROM) {
			const cardWidth = (width - PAIR_GAP) / 2
			return build('pair', 2, {width: cardWidth, height: Math.round(cardWidth / PAIR_ASPECT)})
		}
		return build(mode, 1, {width, height: Math.max(120, cap)})
	}
	return build(mode, 1, {width, height: cardHeight})
}

// The width of a wide card's hero: the rest, less the seam, is its highlights'
export const heroWidth = (cardWidth: number) => Math.round(((cardWidth - SEAM) * HERO_SHARE) / (HERO_SHARE + 1))

export function yearRect(layout: YearsLayout, index: number): CardRect {
	const {columns, card, gap, inset} = layout
	const row = Math.floor(index / columns)
	return {
		x: (index % columns) * (card.width + gap),
		y: inset + row * (card.height + gap),
		width: card.width,
		height: card.height,
	}
}

// A run of cards, both ends included; `end < start` when it holds none
export type CardRange = {start: number; end: number}
const NO_CARDS: CardRange = {start: 0, end: -1}

// The cards within `overscan` of what is on screen
export function yearsVisible(layout: YearsLayout, scrollTop: number, height: number, overscan: number): CardRange {
	const {columns, card, gap, inset, count} = layout
	if (count === 0) return NO_CARDS
	const pitch = card.height + gap
	const rows = Math.ceil(count / columns)
	const first = Math.max(0, Math.floor((scrollTop - overscan - inset + gap) / pitch))
	const last = Math.min(rows - 1, Math.floor((scrollTop + height + overscan - inset) / pitch))
	if (last < first) return NO_CARDS
	return {start: first * columns, end: Math.min(count - 1, (last + 1) * columns - 1)}
}

const clampScroll = (total: number, height: number, target: number) => Math.max(0, Math.min(target, total - height))

// The scrollTop that puts a year's card first under the bar: where a change
// of level lands on it. The newest year's is 0, the top.
export function yearScrollTop(layout: YearsLayout, index: number, height: number) {
	if (index < layout.columns) return 0
	return clampScroll(layout.total, height, yearRect(layout, index).y - layout.landing)
}

// The card the eye is on: the first one at least half clear of the bar
export function yearAtTop(layout: YearsLayout, scrollTop: number) {
	const {columns, card, gap, count} = layout
	if (count === 0) return undefined
	// (Under the bar where it is: at rest above the first card, pinned once scrolled)
	const under = scrollTop <= 0 ? layout.inset : layout.landing
	const row = Math.max(0, Math.ceil((scrollTop + under - layout.inset - card.height / 2) / (card.height + gap)))
	return Math.min(count - 1, row * columns)
}

// The card at the middle of what is on screen: the one whose covers are
// wanted first (see watchCoverFocus)
export function yearAtMiddle(layout: YearsLayout, scrollTop: number, height: number) {
	const {columns, card, gap, inset, count} = layout
	if (count === 0) return undefined
	const row = Math.max(0, Math.floor((scrollTop + height / 2 - inset) / (card.height + gap)))
	return Math.min(count - 1, row * columns)
}

// ── Months ────────────────────────────────────────────────────────────────

export type MonthsSection = {
	year: number
	// The first of its cards in the run of all of them, and how many it has
	start: number
	count: number
	// Its header row's top; its cards start HEADER_HEIGHT below
	top: number
}

export type MonthsLayout = {
	columns: number
	count: number
	card: {width: number; height: number}
	gap: number
	radius: number
	// A phone's cards: square, with smaller type
	compact: boolean
	inset: number
	landing: number
	// A year whose header row's top is this far below the scroll position (or
	// further up) is the one the bar names: where its title and the bar's coincide
	handoff: number
	sections: MonthsSection[]
	total: number
}

const THREE_FROM = 720
// A card taller than this share of what the eye can see gets another column
const MONTH_MAX_SHARE = 0.55
const MONTH_ASPECT = 14 / 9
const MAX_COLUMNS = 6

export function monthsLayout({
	width,
	height,
	inset,
	landing,
	trailing,
	handoff,
	years,
}: CardBox & {handoff: number; years: readonly {year: number; months: number}[]}): MonthsLayout {
	const compact = width < PLAIN_FROM
	const gap = compact ? 8 : 12
	const aspect = compact ? 1 : MONTH_ASPECT
	const sized = (columns: number) => {
		const cardWidth = (width - gap * (columns - 1)) / columns
		return {width: cardWidth, height: Math.round(cardWidth / aspect)}
	}
	let columns = width >= THREE_FROM ? 3 : 2
	const cap = Math.max(0, height - inset) * MONTH_MAX_SHARE
	while (cap > 0 && sized(columns).height > cap && columns < MAX_COLUMNS) columns++
	const card = sized(columns)
	// The first section's header is the bar's title: its row is the band just
	// under the bar, so its cards start at the inset itself, as the grid's do
	let top = Math.max(0, inset - HEADER_HEIGHT)
	let start = 0
	const sections: MonthsSection[] = []
	for (const {year, months} of years) {
		if (months <= 0) continue
		sections.push({year, start, count: months, top})
		const rows = Math.ceil(months / columns)
		top += HEADER_HEIGHT + rows * card.height + (rows - 1) * gap + sectionSpace(compact)
		start += months
	}
	return {
		columns,
		count: start,
		card,
		gap,
		radius: compact ? 14 : 18,
		compact,
		inset,
		landing,
		handoff,
		sections,
		total: (sections.length > 0 ? top - sectionSpace(compact) : inset) + trailing,
	}
}

// Between a year's last row and the next year's header row
const sectionSpace = (compact: boolean) => (compact ? 8 : 14)

// The section a card is in (the last one starting at or before it)
export function sectionOf(layout: MonthsLayout, index: number) {
	const {sections} = layout
	let lo = 0
	let hi = sections.length - 1
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1
		if (sections[mid]!.start <= index) lo = mid
		else hi = mid - 1
	}
	return lo
}

export function monthRect(layout: MonthsLayout, index: number): CardRect {
	const {columns, card, gap} = layout
	const section = layout.sections[sectionOf(layout, index)]!
	const within = index - section.start
	return {
		x: (within % columns) * (card.width + gap),
		y: section.top + HEADER_HEIGHT + Math.floor(within / columns) * (card.height + gap),
		width: card.width,
		height: card.height,
	}
}

const sectionBottom = (layout: MonthsLayout, section: MonthsSection) => {
	const rows = Math.ceil(section.count / layout.columns)
	return section.top + HEADER_HEIGHT + rows * layout.card.height + (rows - 1) * layout.gap
}

// The last section whose header row starts at or above `y` (the first, above them all)
export function sectionAt(layout: MonthsLayout, y: number) {
	const {sections} = layout
	let lo = 0
	let hi = sections.length - 1
	while (lo < hi) {
		const mid = (lo + hi + 1) >> 1
		if (sections[mid]!.top <= y) lo = mid
		else hi = mid - 1
	}
	return lo
}

// The cards within `overscan` of what is on screen: whole rows, one run
export function monthsVisible(layout: MonthsLayout, scrollTop: number, height: number, overscan: number): CardRange {
	const {sections, columns, card, gap, count} = layout
	if (count === 0) return NO_CARDS
	const from = scrollTop - overscan
	const to = scrollTop + height + overscan
	const pitch = card.height + gap
	// The first section that ends below the top of the band …
	let first = sectionAt(layout, from)
	if (sectionBottom(layout, sections[first]!) < from && first < sections.length - 1) first++
	// … and the last that starts above its bottom
	const last = sectionAt(layout, to)
	if (last < first) return NO_CARDS
	const head = sections[first]!
	const headRow = Math.max(0, Math.floor((from - (head.top + HEADER_HEIGHT) + gap) / pitch))
	const tail = sections[last]!
	const tailRow = Math.floor((to - (tail.top + HEADER_HEIGHT)) / pitch)
	const start = Math.min(head.start + head.count - 1, head.start + headRow * columns)
	const end =
		tailRow < 0 ? tail.start - 1 : Math.min(tail.start + tail.count - 1, tail.start + (tailRow + 1) * columns - 1)
	return end < start ? NO_CARDS : {start, end}
}

// The sections whose header rows are within `overscan` of the screen
export function headersVisible(layout: MonthsLayout, scrollTop: number, height: number, overscan: number) {
	const from = scrollTop - overscan - HEADER_HEIGHT
	const to = scrollTop + height + overscan
	return layout.sections.filter((section) => section.top >= from && section.top <= to)
}

// The year the bar names at a scroll position: the last whose header has
// reached the hand-off, or the first until any has
export function sectionNamedAt(layout: MonthsLayout, scrollTop: number) {
	return sectionAt(layout, scrollTop + layout.handoff)
}

// The scrollTop that hands a year's title to the bar, its first row coming
// out from under it: the year is what the bar says, which is what was asked
// for. (A pixel past the line, so a position the browser rounds can't fall
// short of it.) The newest year's is 0, the top.
export function sectionScrollTop(layout: MonthsLayout, section: number, height: number) {
	const {sections, total, handoff} = layout
	if (section <= 0 || sections.length === 0) return 0
	return clampScroll(total, height, sections[section]!.top - handoff + 1)
}

// The scrollTop that makes a month's row the first under the bar. The first
// row of a year lands as the year does.
export function monthScrollTop(layout: MonthsLayout, index: number, height: number) {
	const at = sectionOf(layout, index)
	const section = layout.sections[at]
	if (!section) return 0
	if (index - section.start < layout.columns) return sectionScrollTop(layout, at, height)
	return clampScroll(layout.total, height, monthRect(layout, index).y - layout.landing)
}

// The card the eye is on: the first of the first row at least half clear of the bar
export function monthAtTop(layout: MonthsLayout, scrollTop: number) {
	const {sections, columns, card, gap, inset, landing, count} = layout
	if (count === 0) return undefined
	// (Under the bar where it is: at rest above the first card, pinned once scrolled)
	const under = scrollTop + (scrollTop <= 0 ? inset : landing)
	const line = under - card.height / 2
	for (let at = sectionAt(layout, under); at < sections.length; at++) {
		const section = sections[at]!
		const rows = Math.ceil(section.count / columns)
		const row = Math.max(0, Math.ceil((line - (section.top + HEADER_HEIGHT)) / (card.height + gap)))
		if (row < rows) return section.start + row * columns
	}
	return count - 1
}

// The first card of the row at the middle of what is on screen: the one
// whose covers are wanted first (see watchCoverFocus)
export function monthAtMiddle(layout: MonthsLayout, scrollTop: number, height: number) {
	const {sections, columns, card, gap, count} = layout
	if (count === 0) return undefined
	const y = scrollTop + height / 2
	const section = sections[sectionAt(layout, y)]!
	const rows = Math.ceil(section.count / columns)
	const row = Math.min(rows - 1, Math.max(0, Math.floor((y - (section.top + HEADER_HEIGHT)) / (card.height + gap))))
	return section.start + row * columns
}

// Where an arrow key takes the focus from a card, in two dimensions: along
// the reading order, or to the card above or below — across a year's header
// to the nearest column the row there has. Undefined at an edge.
export type CardMove = 'previous' | 'next' | 'up' | 'down' | 'first' | 'last'
export function monthNeighbor(layout: MonthsLayout, index: number, move: CardMove): number | undefined {
	const {sections, columns, count} = layout
	if (count === 0) return undefined
	if (move === 'first') return 0
	if (move === 'last') return count - 1
	if (move === 'previous') return index > 0 ? index - 1 : undefined
	if (move === 'next') return index < count - 1 ? index + 1 : undefined
	const at = sectionOf(layout, index)
	const section = sections[at]!
	const within = index - section.start
	const column = within % columns
	if (move === 'up') {
		if (within >= columns) return index - columns
		const above = sections[at - 1]
		if (!above) return undefined
		const lastRow = Math.floor((above.count - 1) / columns) * columns
		return above.start + Math.min(above.count - 1, lastRow + column)
	}
	if (within + columns < section.count) return index + columns
	// A short last row under this one: its last card
	if (Math.floor(within / columns) < Math.floor((section.count - 1) / columns)) return section.start + section.count - 1
	const below = sections[at + 1]
	if (!below) return undefined
	return below.start + Math.min(below.count - 1, column)
}

export function yearNeighbor(layout: YearsLayout, index: number, move: CardMove): number | undefined {
	const {columns, count} = layout
	if (count === 0) return undefined
	const to =
		move === 'first'
			? 0
			: move === 'last'
				? count - 1
				: move === 'previous'
					? index - 1
					: move === 'next'
						? index + 1
						: move === 'up'
							? index - columns
							: Math.min(count - 1, index + columns)
	return to < 0 || to >= count || to === index ? undefined : to
}

// ── What is drawn ─────────────────────────────────────────────────────────

// The cards to draw: the run near the screen, and the one in focus however
// far the list is scrolled from it (a card that unmounted would take the
// focus with it). Never one the list does not have: the run is worked out as
// a list is placed, so for the one render between a library losing a year
// and its cards being placed again it is the run of the list before.
export function cardsToDraw(range: CardRange, active: number | undefined, count: number): number[] {
	const indices: number[] = []
	for (let index = Math.max(0, range.start); index <= Math.min(range.end, count - 1); index++) indices.push(index)
	if (active !== undefined && active >= 0 && active < count && (active < range.start || active > range.end))
		indices.push(active)
	return indices
}

// Where a card is once the list it is in has changed: the same year's or
// month's, wherever that now comes, or when it has gone the card that took
// its place. Undefined in a list left with nothing.
export function placeAfter<Key>(index: number, was: readonly Key[], now: readonly Key[]): number | undefined {
	if (now.length === 0) return undefined
	const at = index < was.length ? now.indexOf(was[index]!) : -1
	return at === -1 ? Math.min(Math.max(0, index), now.length - 1) : at
}

// ── Which rendition ───────────────────────────────────────────────────────

// The smallest rendition that covers a slot. A rendition is scaled until its
// short edge reaches its size (see CONTRACT.md), so a photo of this shape
// fills a slot of w × h device px without being drawn larger than it is when
// its short edge is at least what the slot asks of it; within a tenth of
// that is close enough that the next size up is not worth its bytes.
export function thumbSizeForSlot(width: number, height: number, aspect: number): 192 | 512 | 1280 {
	const needed = aspect >= 1 ? Math.max(height, width / aspect) : Math.max(width, height * aspect)
	return needed * 0.9 <= 192 ? 192 : needed * 0.9 <= 512 ? 512 : 1280
}
