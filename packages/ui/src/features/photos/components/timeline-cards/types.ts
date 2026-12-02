import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {Item} from '@/features/photos/hooks/use-items'

// Years and Months: the Library as cards, one a year or one a month, each
// with a photograph that stands for it. This file is the contract between
// the two halves of that: what works out the covers (the calendar, the reads,
// the rule that picks a photo, the places), and what draws them (the views,
// the cards, the skim, the way down into the grid).

// The three levels of the Library's timeline. Days is the grid.
export type Level = 'years' | 'months' | 'days'

// What a card shows of the photo that stands for it: enough to draw it from
// its first frame (its colour, its shape) and to ask for the right rendition.
export type Cover = Pick<Item, 'id' | 'kind' | 'takenAt' | 'width' | 'height' | 'tint' | 'isFavorite'>

// One month that holds items
export type MonthCard = {
	key: MonthKey
	count: number
	// The photo for the month: the same one on its Months card, in its year
	// card's skim, and (when it is chosen for them) as its year's hero or side.
	// Undefined until it is known.
	cover?: Cover
	// Where the month went, when a trip made most of it ("Japan"). Undefined
	// while unknown; null when there is nothing to say.
	place?: string | null
	// How many of `count` are videos, for "198 photos, 3 videos". Undefined
	// while unknown, and for good in a year with more videos than one read
	// brings: the card then says "198 items".
	videos?: number
}

// Everything the cards of one year show. A year card reads its own; a month
// card reads its year's and takes its month.
export type YearRecord = {
	year: number
	// From the calendar: always there, before any cover is
	count: number
	// The months that hold items, newest first
	months: MonthCard[]
	// The months whose covers the year card shows, hero first, then up to two
	// more from other times of the year. Empty until covers are known.
	covers: MonthKey[]
	// How many of `count` are videos, for "406 photos, 21 videos". Undefined while unknown.
	videos?: number
	// What made the year different ("Japan and Hawaii"). Undefined while
	// unknown; null when there is nothing to say.
	story?: string | null
	// True once nothing more is coming for this record without the library changing
	settled: boolean
}

// The read side, implemented by the covers engine:
//
//   useLibraryCalendar(): {years: Array<{year: number; count: number; months: Array<{key: MonthKey; count: number}>}>} | undefined
//     From library.summary alone: every card that exists, with its count, at once.
//
//   useYearRecord(year: number, options?: {enabled?: boolean; base?: ItemFilter}): YearRecord
//     Always returns a record (calendar-only at first), and fills it in. Asking
//     is what schedules the year's reads; `enabled: false` only reads what is known.
//
//   prefetchMonthCovers(year) is implied by useYearRecord: a record carries all
//   of its year's month covers, so the skim needs nothing more.
//
// Beside those (all in use-year-record.ts):
//
//   coverSlots(record.months.length): 1 | 3
//     How many photos the year card will show once its covers are in, from the
//     calendar alone. `covers` fills in hero first, so a card that sized itself
//     by `covers.length` would change shape as they arrive: size it by this.
//
//   watchCoverFocus(read: () => MonthKey | undefined): () => void
//     The view on screen says which month is at the middle of its viewport, so
//     the years nearest it are read first. Optional: without it, in the order asked.
//
//   reportMissingCover(id: string): void
//     A cover's thumbnail would not load after its retries: its card moves to
//     the next best photo and its year is read again.
