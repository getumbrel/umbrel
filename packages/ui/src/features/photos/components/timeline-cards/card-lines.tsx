import {useReducedMotion} from 'motion/react'
import {Fragment, useEffect, useRef, useState, type CSSProperties} from 'react'
import {useTranslation} from 'react-i18next'

import {CountText} from '@/components/ui/count-text'
import {countsOf, saysMore, type Counted, type LinesForm} from '@/features/photos/components/timeline-cards/card-text'

// How long a card waits to hear everything its lines could say before it
// says what it knows. Long enough that a first visit on a good link says it
// all at once: said sooner, the lines came up short a moment before the rest
// arrived, and were no sooner read than they changed.
const LINES_WAIT_MS = 1200
// More that arrives while the rest is still on its way waits this long for it
const MORE_WAIT_MS = 3000
// … and lines that were said short stand at least this long before fuller
// ones take their place: long enough to have been read
const LINES_STAND_MS = 1600
// The lines give way to fuller ones in this long, and the fuller ones come in in this
const LINES_OUT_MS = 110
const LINES_IN_MS = 180
const NO_COUNTS: readonly Counted[] = []

// The lines under a card's name: how much it holds, and (a year's story, a
// month's place) what there is to say of it. They come from reads that land
// after the card is on screen, and a card on screen is not rearranged by
// them: what the lines say, and in what form, is settled as the card mounts
// when everything is already known (a card come back to), otherwise the
// moment it is, or after a short wait with whatever is known by then.
//
// What was said short is said in full when the rest arrives: once, as one
// quiet cross-fade of the lines in the rows they already had ("569 items"
// giving way to "Italy" over "568 photos, 1 video"), so that the first
// visit to a year, on a link that took its time, is not left without the
// one line that says what the year was. Nothing else on the card moves, and
// once everything has been said the form is kept for as long as the card is
// on screen: only the numbers move after that.
export function useCardLines({
	count,
	videos,
	extra,
	settled,
}: {
	count: number
	// How many of `count` are videos; undefined while unknown
	videos: number | undefined
	// The story or the place: undefined while unknown, null when there is none
	extra: string | null | undefined
	// Nothing more is coming
	settled: boolean
}) {
	const {t, i18n} = useTranslation()
	const language = i18n.language
	const reduceMotion = useReducedMotion() ?? false
	const known = settled || (videos !== undefined && extra !== undefined)
	const now: LinesForm = {split: videos !== undefined, extra: extra ?? undefined, language}
	// What has been said, and whether that is all there will be to say
	const [said, setSaid] = useState<(LinesForm & {whole: boolean}) | undefined>(() =>
		known ? {...now, whole: true} : undefined,
	)
	if (!said && known) setSaid({...now, whole: true})
	const latest = useRef({now, known})
	latest.current = {now, known}
	// When lines that are not the whole of it were said
	const saidShortAt = useRef(0)
	const waiting = said === undefined
	useEffect(() => {
		if (!waiting) return
		const timer = window.setTimeout(() => {
			saidShortAt.current = performance.now()
			setSaid((current) => current ?? {...latest.current.now, whole: latest.current.known})
		}, LINES_WAIT_MS)
		return () => window.clearTimeout(timer)
	}, [waiting])

	// There is more to say than was said: the lines step back, and come in again saying it
	const more = said !== undefined && !said.whole && saysMore(now, said)
	const all = said !== undefined && !said.whole && known
	const [stepping, setStepping] = useState(false)
	useEffect(() => {
		if (!more) {
			// Everything is known and it is what was said: that is the form, then
			if (all) setSaid((current) => current && {...current, whole: true})
			return
		}
		let swap = 0
		const step = window.setTimeout(
			() => {
				setStepping(true)
				swap = window.setTimeout(
					() => {
						setSaid({...latest.current.now, whole: latest.current.known})
						setStepping(false)
					},
					reduceMotion ? 0 : LINES_OUT_MS,
				)
			},
			all ? Math.max(0, saidShortAt.current + LINES_STAND_MS - performance.now()) : MORE_WAIT_MS,
		)
		return () => {
			window.clearTimeout(step)
			window.clearTimeout(swap)
			setStepping(false)
		}
		// (What is known now is read when the lines are said again: `latest`)
	}, [more, all, now.split, now.extra, reduceMotion])

	const split = said?.split ?? false
	// (Said again in the language the card is now read in)
	const saidExtra = said === undefined ? undefined : said.language === language ? said.extra : (extra ?? said.extra)
	const shown = said !== undefined && !stepping
	const counts = countsOf({t, language, count, videos, split})
	return {
		// Whether the lines are drawn: once they have been settled, and not
		// while they step back for fuller ones
		shown,
		// … and how they come and go
		style: {
			opacity: shown ? 1 : 0,
			transition: reduceMotion ? undefined : `opacity ${shown ? LINES_IN_MS : LINES_OUT_MS}ms ease-out`,
		} satisfies CSSProperties,
		extra: saidExtra,
		counts,
		// … as they are drawn: not at all until the lines are settled. A number
		// drawn before then, unseen, would be seen rolling to the one the settled
		// form has ("569 items" to "568 photos") as the line came in.
		drawn: said === undefined ? NO_COUNTS : counts,
		// What the counts are told apart as. A line is drawn anew for each (see
		// CountsLine): its numbers roll when they change, not when their words do.
		form: split ? 'split' : 'whole',
		// The same form for a part of what the card holds (a month of its
		// year): its photos and videos when it is known how many of it are
		// videos (the part's own count, or none at all in the whole), its items
		// otherwise
		countsFor: (part: number, partVideos?: number): Counted[] =>
			countsOf({
				t,
				language,
				count: part,
				videos: partVideos ?? (videos === 0 ? 0 : undefined),
				split,
			}),
	}
}

// "406 photos, 21 videos", each number rolling to its new value when it
// changes. Each fact is a piece of its own that does not break: in a line
// that drops what it has no room for (see MonthCard), a fact is there whole
// or not at all. `form` is what the counts are told apart as (see
// useCardLines): another form is another line, whose numbers do not roll in
// from the last one's.
export function CountsLine({counts, form, separator}: {counts: readonly Counted[]; form: string; separator: string}) {
	return counts.map((counted, index) => (
		<Fragment key={`${form}:${index}`}>
			<span className='whitespace-pre'>
				{index > 0 && separator}
				<CountText text={counted.text} number={counted.number} />
			</span>
		</Fragment>
	))
}
