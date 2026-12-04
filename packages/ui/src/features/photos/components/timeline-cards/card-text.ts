// The words on a year's and a month's card. Pure: no React.

import type {TFunction} from 'i18next'

import {monthStartUtc, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {capitalizeDate} from '@/utils/date-time'
import {formatNumberI18n} from '@/utils/number'

const namesByLanguage = new Map<string, string[]>()

// The twelve months as a card names them: on their own, January first. A
// month asked for alone is not always the month named alone (Greek gives
// "Νοεμβρίου", of November), so each is taken from the month as a heading
// names it with its year ("Νοέμβριος 2026"), which is what the grid's own
// headers say. Where that is only a number (Japanese and Chinese write
// "2026年11月") the month alone is right: "11月".
export function monthNames(language: string): string[] {
	const known = namesByLanguage.get(language)
	if (known) return known
	const alone = new Intl.DateTimeFormat(language, {month: 'long', timeZone: 'UTC'})
	const headed = new Intl.DateTimeFormat(language, {month: 'long', year: 'numeric', timeZone: 'UTC'})
	const names = Array.from({length: 12}, (_, month) => {
		const date = new Date(Date.UTC(2021, month, 1))
		const part = headed.formatToParts(date).find(({type}) => type === 'month')?.value
		return capitalizeDate(part && /\p{L}/u.test(part) ? part : alone.format(date), language)
	})
	namesByLanguage.set(language, names)
	return names
}

// "August 2026": a month with its year, as the grid's headers write it
export function monthTitle(key: MonthKey, language: string) {
	const title = new Date(monthStartUtc(key)).toLocaleDateString(language, {
		month: 'long',
		year: 'numeric',
		timeZone: 'UTC',
	})
	return capitalizeDate(title, language)
}

// One counted thing ("406 photos"): its words, and the number in them, which
// is drawn rolling when it changes (see CountText)
export type Counted = {text: string; number: string}

// What a card counts: "406 photos" and "21 videos" when it is known how many
// of its items are videos, "427 items" when it is not. `split` says which the
// card settled on when it first had something to say: a line on screen keeps
// its form, and only its numbers move.
export function countsOf({
	t,
	language,
	count,
	videos,
	split,
}: {
	t: TFunction
	language: string
	count: number
	videos: number | undefined
	split: boolean
}): Counted[] {
	const counted = (n: number, of: 'photo' | 'video' | 'item'): Counted => {
		const number = formatNumberI18n({n, showDecimals: false, locale: language})
		const text =
			of === 'photo'
				? t('photos-source.photo-count', {count: n, formattedCount: number})
				: of === 'video'
					? t('photos-source.video-count', {count: n, formattedCount: number})
					: t('photos-actions.item-count', {count: n, formattedCount: number})
		return {text, number}
	}
	if (!split || videos === undefined) return [counted(count, 'item')]
	const photos = Math.max(0, count - videos)
	if (videos <= 0) return [counted(photos, 'photo')]
	if (photos === 0) return [counted(videos, 'video')]
	return [counted(photos, 'photo'), counted(videos, 'video')]
}

// The form a card's lines are said in: whether what it holds is told apart
// as photos and videos, and what there is to say of it (a year's story, a
// month's place), in the language it was said in
export type LinesForm = {split: boolean; extra: string | undefined; language: string}

// Whether there is more to say now than was said: the split, or a story,
// where there was none. (A story that has changed, or a count, is not more.)
export function saysMore(now: LinesForm, said: LinesForm) {
	return (now.split && !said.split) || (now.extra !== undefined && said.extra === undefined)
}

// Joined facts on a card are set apart by a comma, as everywhere in umbrelOS:
// never a middle dot or a dash
export const FACT_SEPARATOR = ', '
export const joinFacts = (facts: readonly string[]) => facts.join(FACT_SEPARATOR)

// "2011 – 2026": the years a library spans, written as an album's dates are
// (see formatAlbumDates); a library of one year is that year
export function yearSpan(newest: number, oldest: number, language: string) {
	const format = new Intl.DateTimeFormat(language, {year: 'numeric', timeZone: 'UTC'})
	const year = (value: number) => format.format(new Date(Date.UTC(value, 0, 1)))
	return newest === oldest ? year(newest) : `${year(oldest)}\u2009–\u2009${year(newest)}`
}
