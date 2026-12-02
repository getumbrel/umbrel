// The rule that picks the photo standing for a month, and the months standing
// for a year. Pure: no React, no network. It works from what a list item
// already carries, plus one thing the map knows (whether the photo has a
// place), so it costs no request of its own.
//
// It cannot see a photograph. It cannot tell a sharp one from a blurred one,
// or whether anyone is in it. What it can do is keep the embarrassing ones
// off a cover (screenshots, saved graphics, blank or tiny frames, shapes that
// crop badly) and lean towards the day of the month that mattered. A
// favourite outranks everything, which makes favouriting the way to choose a
// cover: it works on every device, and needs no control of its own.

import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Item} from '@/features/photos/hooks/use-items'
import {MS_PER_MINUTE} from '@/utils/date-time'

import {medianCount} from './calendar'
import type {Cover} from './types'

const DAY_MS = 86_400_000

// What of an item a card needs
export const coverOf = ({id, kind, takenAt, width, height, tint, isFavorite}: Item): Cover => ({
	id,
	kind,
	takenAt,
	width,
	height,
	tint,
	isFavorite,
})

// The day a photo was taken on where it was taken: by its own clock when the
// camera wrote one, by UTC otherwise
export const localDayOf = (item: {takenAt: number; takenAtOffsetMinutes?: number}) =>
	Math.floor((item.takenAt + (item.takenAtOffsetMinutes ?? 0) * MS_PER_MINUTE) / DAY_MS)

// How light and how coloured a photo is on the whole, from its average colour
// (0xRRGGBB): `chroma` is how far its channels are apart, `saturation` the
// same as a share of the brightest. Undefined for an item with no tint yet.
export function toneOf(tint: number | undefined) {
	if (tint === undefined || tint < 0) return undefined
	const red = ((tint >> 16) & 255) / 255
	const green = ((tint >> 8) & 255) / 255
	const blue = (tint & 255) / 255
	const max = Math.max(red, green, blue)
	const min = Math.min(red, green, blue)
	return {
		luma: 0.2126 * red + 0.7152 * green + 0.0722 * blue,
		chroma: max - min,
		saturation: max === 0 ? 0 : (max - min) / max,
	}
}

// What a candidate is weighed against: the others it came with
export type ScoreContext = {
	// Whether the map has a place for it. Undefined when the map was not asked
	// (or did not answer), which counts for nobody.
	located?: boolean
	// How many of the candidates were taken on its day, itself included
	sameDay: number
	// Where it sits in that day, from 0 (the first taken) to 1 (the last)
	position: number
}

// A day this busy, or busier, is as busy as a day gets
const BUSY_DAY = 20

// Every term of the score, by name: what each is worth is one line here
export function scoreParts(item: Item, {located, sameDay, position}: ScoreContext) {
	const aspect = item.width / Math.max(1, item.height)
	const shortEdge = Math.min(item.width, item.height)
	const tone = toneOf(item.tint)
	// A camera wrote this file (it knew its own time zone): not a saved
	// graphic, a scan or a download
	const camera = item.takenAtOffsetMinutes !== undefined
	return {
		favourite: item.isFavorite ? 1000 : 0,
		// A video's still is a cover only when there is nothing better
		video: item.kind !== 'video' ? 0 : item.isFavorite ? -50 : -150,
		subKind:
			item.subKind === 'screenshot'
				? -600
				: item.subKind === 'spherical'
					? -400
					: item.subKind === 'panorama'
						? -60
						: item.subKind === 'live'
							? 20
							: 0,
		camera: camera ? 120 : 0,
		// … and one that knew where it was is more surely a photograph still
		place: located ? 120 : 0,
		// Covers are wide slots: a wide photo fills one, a tall one loses most of itself
		shape:
			aspect >= 1.2 && aspect <= 2
				? 120
				: aspect >= 0.9 && aspect < 1.2
					? 60
					: aspect >= 0.6 && aspect < 0.9
						? 0
						: aspect > 2 && aspect <= 3.2
							? -20
							: -200,
		size: shortEdge < 600 ? -300 : shortEdge < 1000 ? -80 : 0,
		// A frame that is nearly black or nearly white is a lens cap or a document
		light: tone && (tone.luma < 0.1 || tone.luma > 0.86) ? -120 : 0,
		// … and one that is a single strong colour all over is a graphic. Short
		// of that, a picture with some colour in it goes before a grey one. (A
		// warm dark photo, a campfire or a candlelit table, is very saturated
		// for how little light it has: it is told from a graphic by its
		// chroma, which stays low.)
		colour: !tone ? 0 : tone.chroma > 0.45 ? -100 : tone.saturation > 0.18 ? 40 : 0,
		// The day of the month that had the most taken on it is the day that
		// mattered. For files no camera wrote it counts half: a busy day of
		// those is as likely a batch of downloads as an outing.
		day: Math.round((camera ? 200 : 100) * Math.min(1, sameDay / BUSY_DAY)),
		// … and the middle of it is where it was happening
		middle: Math.round(60 * (1 - 2 * Math.abs(position - 0.5))),
	}
}

export const scoreOf = (item: Item, context: ScoreContext) =>
	Object.values(scoreParts(item, context)).reduce((sum, part) => sum + part, 0)

// A photo that could be a cover, and what it scored among the ones it came with
export type CoverPick = {cover: Cover; score: number}
// A month's cover, and the next best: what takes its place the moment it is deleted
export type MonthPick = CoverPick & {more: CoverPick[]}

type Ranked = {item: Item; score: number}

// The candidates of one month, best first. The order is total (score, then
// the newer, then the id), so the same candidates give the same cover on
// every device, in whatever order they arrived.
export function rank(items: readonly Item[], located?: ReadonlySet<string>): Ranked[] {
	const days = new Map<number, Item[]>()
	const seen = new Set<string>()
	for (const item of items) {
		// (the same item can come from two reads)
		if (seen.has(item.id)) continue
		seen.add(item.id)
		const day = localDayOf(item)
		const taken = days.get(day)
		if (taken) taken.push(item)
		else days.set(day, [item])
	}
	const ranked: Ranked[] = []
	for (const taken of days.values()) {
		taken.sort((a, b) => a.takenAt - b.takenAt || (a.id < b.id ? -1 : 1))
		taken.forEach((item, index) => {
			const position = taken.length === 1 ? 0.5 : index / (taken.length - 1)
			const context = {located: located?.has(item.id), sameDay: taken.length, position}
			ranked.push({item, score: scoreOf(item, context)})
		})
	}
	return ranked.sort((a, b) => b.score - a.score || b.item.takenAt - a.item.takenAt || (a.item.id < b.item.id ? -1 : 1))
}

// How many runners-up a month keeps
const RUNNERS_UP = 2

// A month's cover from its candidates: the best of them, with the next best
// from other days (a cover that is deleted often goes with the rest of its
// day), or from the same days when there are no others
export function monthPick(items: readonly Item[], located?: ReadonlySet<string>): MonthPick | undefined {
	const [best, ...rest] = rank(items, located)
	if (!best) return undefined
	const days = new Set([localDayOf(best.item)])
	const more: Ranked[] = []
	for (const candidate of rest) {
		if (more.length === RUNNERS_UP) break
		const day = localDayOf(candidate.item)
		if (days.has(day)) continue
		days.add(day)
		more.push(candidate)
	}
	for (const candidate of rest) {
		if (more.length === RUNNERS_UP) break
		if (!more.includes(candidate)) more.push(candidate)
	}
	const pick = ({item, score}: Ranked): CoverPick => ({cover: coverOf(item), score})
	return {...pick(best), more: more.map(pick)}
}

// A cover that has been shown is kept: a card does not change its picture
// because a newer read liked another one a little better. It gives way when
// it is gone (deleted), or when the newer read found a favourite and it is
// not one. The runners-up always follow the newer read.
export function stickyPick(
	shown: MonthPick | undefined,
	fresh: MonthPick | undefined,
	gone = false,
): MonthPick | undefined {
	// (a read made while a delete is still being carried out can hold the deleted photo yet)
	if (shown && gone) return fresh && pickWithout(fresh, new Set([shown.cover.id]))
	if (!shown) return fresh
	if (!fresh) return shown
	if (fresh.cover.id === shown.cover.id) return fresh
	if (fresh.cover.isFavorite && !shown.cover.isFavorite) return fresh
	return {...shown, more: [fresh, ...fresh.more].filter(({cover}) => cover.id !== shown.cover.id).slice(0, RUNNERS_UP)}
}

// A month's pick once photos have been deleted: the best of what is left of it
export function pickWithout(pick: MonthPick, ids: ReadonlySet<string>): MonthPick | undefined {
	const [best, ...more] = [pick, ...pick.more].filter(({cover}) => !ids.has(cover.id))
	return best && {cover: best.cover, score: best.score, more}
}

// ── A year's three ────────────────────────────────────────────────────────

// A month of a year, with its cover once that is known
export type YearMonth = {key: MonthKey; count: number; pick?: CoverPick}

// Two covers this close in colour (the distance between their tints, each
// channel from 0 to 1) read as the same picture twice
const SAME_TINT = 0.12

function tintDistance(a: Cover, b: Cover) {
	if (a.tint === undefined || b.tint === undefined) return 1
	const channel = (shift: number) => (((a.tint! >> shift) & 255) - ((b.tint! >> shift) & 255)) / 255
	return Math.hypot(channel(16), channel(8), channel(0))
}

// What a month's cover is worth to its year: its own score, and more for a
// month that held more of the year than most (so the hero comes from a month
// that mattered)
export function yearWeight(month: YearMonth, median: number) {
	if (!month.pick) return -Infinity
	return month.pick.score + Math.round(150 * Math.log2(1 + month.count / Math.max(1, median)))
}

// The months whose covers a year card shows: the hero, then up to two more,
// picked one at a time. A favourite goes before anything that is not one.
// After the first, a month that is not next to one already picked goes
// before one that is, and a cover of another colour before one of the same:
// three pictures of three times of the year, not three of one week. Then the
// weightier month, then the newer.
//
// `complete` is whether every month's cover is in. Until then only favourites
// are picked (they are known first, and nothing that arrives later can come
// before them), so what is picked early is the start of what is picked in the
// end: a card never has a cover taken back.
// `kept` are months to start from: the ones a card is already showing.
export function yearCovers(
	months: readonly YearMonth[],
	{complete, kept = []}: {complete: boolean; kept?: readonly MonthKey[]},
): MonthKey[] {
	const median = medianCount(months)
	const withCover = months.filter((month): month is YearMonth & {pick: CoverPick} => month.pick !== undefined)
	const picked = kept.flatMap((key) => withCover.find((month) => month.key === key) ?? []).slice(0, 3)
	while (picked.length < 3) {
		const left = withCover.filter((month) => !picked.includes(month))
		const favourites = left.filter(({pick}) => pick.cover.isFavorite)
		if (favourites.length === 0 && !complete) break
		const pool = favourites.length > 0 ? favourites : left
		if (pool.length === 0) break
		const alike = (month: (typeof pool)[number]) =>
			(picked.some((other) => Math.abs(other.key - month.key) <= 1) ? 1 : 0) +
			(picked.some((other) => tintDistance(other.pick.cover, month.pick.cover) < SAME_TINT) ? 1 : 0)
		const [best] = [...pool].sort(
			(a, b) => alike(a) - alike(b) || yearWeight(b, median) - yearWeight(a, median) || b.key - a.key,
		)
		picked.push(best!)
	}
	return picked.map(({key}) => key)
}

// A year's covers once more is known, without moving what a card already
// shows: the months it shows stay where they are while they still have a
// cover, and the rest are picked around them. Unless a favourite has
// appeared that the card does not show: then the year is picked afresh,
// because favouriting a photo is how a cover is chosen.
export function stickyCovers(shown: readonly MonthKey[], months: readonly YearMonth[], complete: boolean): MonthKey[] {
	const fresh = yearCovers(months, {complete})
	const isFavourite = (key: MonthKey | undefined) =>
		months.find((month) => month.key === key)?.pick?.cover.isFavorite === true
	const favourites = (keys: readonly MonthKey[]) => keys.filter(isFavourite).length
	const kept = shown.filter((key) => months.some((month) => month.key === key && month.pick))
	if (kept.length === 0) return fresh
	if ((isFavourite(fresh[0]) && !isFavourite(kept[0])) || favourites(fresh) > favourites(kept)) {
		// (while covers are still arriving the fresh pick is only its favourites:
		// the card keeps as many photos as it had, the ones it showed after them)
		return [...fresh, ...kept.filter((key) => !fresh.includes(key))].slice(0, Math.max(fresh.length, kept.length))
	}
	return yearCovers(months, {complete, kept})
}
