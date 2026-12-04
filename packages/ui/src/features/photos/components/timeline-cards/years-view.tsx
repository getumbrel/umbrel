import {useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent} from 'react'
import {useTranslation} from 'react-i18next'

import {FadedScroller} from '@/features/photos/components/listing/faded-scroller'
import type {Frame} from '@/features/photos/components/listing/surface'
import {monthKeyFor, yearOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import type {LibraryCalendar} from '@/features/photos/components/timeline-cards/calendar'
import {CardsAtRest} from '@/features/photos/components/timeline-cards/card-photo'
import {
	cardsToDraw,
	placeAfter,
	yearAtMiddle,
	yearAtTop,
	yearNeighbor,
	yearRect,
	yearScrollTop,
	yearsLayout,
	yearsVisible,
	type CardBox,
	type CardMove,
	type YearsLayout,
} from '@/features/photos/components/timeline-cards/card-rows'
import {yearSpan} from '@/features/photos/components/timeline-cards/card-text'
import type {Arrive} from '@/features/photos/components/timeline-cards/level'
import {revealCard, useCardWindow, type Ready} from '@/features/photos/components/timeline-cards/use-card-window'
import {watchCoverFocus} from '@/features/photos/components/timeline-cards/use-year-record'
import {YearCard} from '@/features/photos/components/timeline-cards/year-card'
import {usePhotosView} from '@/features/photos/components/view-context'
import {useDockClearance} from '@/modules/desktop/dock'

const MOVES: Record<string, CardMove> = {ArrowUp: 'up', ArrowDown: 'down', Home: 'first', End: 'last'}
// A year's covers are asked for once its card is within this many screens of
// being seen. Cards are mounted further out than that (a scroll arrives on
// cards that are already there, with whatever is known of them), but a first
// screen that read every mounted year's covers at once read as many again
// for years nobody had scrolled to.
const READ_WITHIN = 0.5

// The Library as years: one card a year that holds photos, newest first (see
// YearCard). The bar's title is the span of years the library covers, and
// stays put: every card says its own year.
//
// A list of links to a screen reader, with one tab stop: the arrows move
// between the cards (and, left and right, skim the one in focus).
export function YearsView({
	frame,
	calendar,
	arrive,
	onReady,
	onPrefetch,
}: {
	frame: Frame
	calendar: LibraryCalendar
	// Where to open (read once, as the view mounts)
	arrive: Arrive
	onReady: (ready: Ready) => void
	onPrefetch: (key: MonthKey) => void
}) {
	const {t, i18n} = useTranslation()
	const {
		setSection,
		levels: {travel},
	} = usePhotosView()
	const {years} = calendar
	const count = years.length
	// The years in the order their cards come. The same list for as long as
	// the library holds the same years: a photo landing in one of them is a
	// new calendar, and no reason to lay the cards out again.
	const listed = years.map(({year}) => year)
	const [order, setOrder] = useState(listed)
	// The card the Tab key stops at, and the arrows move from
	const [active, setActive] = useState<number>()
	if (order.length !== listed.length || order.some((year, index) => year !== listed[index])) {
		setOrder(listed)
		// (The same year's card, wherever it now comes in the list)
		if (active !== undefined) setActive(placeAfter(active, order, listed))
	}
	const [opening] = useState(arrive)
	// The year a month falls in, as its place in the list: its own, or when
	// the library holds nothing that year, the one before it
	const indexOf = useCallback(
		(month: MonthKey) => {
			const at = years.findIndex(({year}) => year <= yearOf(month))
			return at === -1 ? years.length - 1 : at
		},
		[years],
	)
	// The month the view was opened on: what it gives back when it is left
	// from the same year, so the level it came from finds its own place again
	const sticky = useRef(opening.month)

	// (Each layout remembers which years it was of: see `keep`)
	const yearsOf = useRef(new WeakMap<YearsLayout, readonly number[]>()).current
	const build = useCallback(
		(box: CardBox) => {
			const layout = yearsLayout({...box, count: order.length})
			yearsOf.set(layout, order)
			return layout
		},
		[order, yearsOf],
	)
	const open = useCallback(
		(layout: YearsLayout, height: number) =>
			opening.restore ?? (opening.month === undefined ? 0 : yearScrollTop(layout, indexOf(opening.month), height)),
		[opening, indexOf],
	)
	const keep = useCallback(
		(was: YearsLayout, now: YearsLayout, scrollTop: number, height: number, resized: boolean) => {
			const at = yearAtTop(was, scrollTop)
			if (scrollTop <= 0 || at === undefined || now.count === 0) return 0
			// The same year's card, wherever it now comes in the list
			const year = yearsOf.get(was)?.[at]
			const found = year === undefined ? -1 : (yearsOf.get(now)?.indexOf(year) ?? -1)
			const index = found === -1 ? Math.min(at, now.count - 1) : found
			// A year came or went under a box that has not moved: the card the
			// eye is on stays exactly where it is
			if (!resized)
				return Math.max(0, Math.min(scrollTop + yearRect(now, index).y - yearRect(was, at).y, now.total - height))
			// As far past where that card lands as it was, in the card's new size
			const offset = scrollTop - (at < was.columns ? 0 : yearRect(was, at).y - was.landing)
			return yearScrollTop(now, index, height) + offset * (now.card.height / was.card.height)
		},
		[yearsOf],
	)
	const {scrollerRef, box, layout, range, near, onScroll, atRest, scrolled} = useCardWindow({
		level: 'years',
		inset: frame.inset,
		landing: frame.fadeTo,
		build,
		visible: yearsVisible,
		near: READ_WITHIN,
		open,
		keep,
		onPlaced: (layout, scrollTop, box) => {
			// The card it landed on: the one that had been opened, when it is come back to as it was
			const on = opening.restore === undefined ? opening.month : (opening.back ?? opening.month)
			const landed = on === undefined ? (yearAtTop(layout, scrollTop) ?? 0) : indexOf(on)
			setActive(landed)
			pendingFocus.current = opening.focus ? landed : undefined
			const scroller = scrollerRef.current
			if (!scroller || on === undefined) return onReady({})
			const rect = yearRect(layout, landed)
			const bounds = scroller.getBoundingClientRect()
			const rtl = getComputedStyle(scroller).direction === 'rtl'
			const x = box.start + rect.x + rect.width / 2
			onReady({
				origin: {
					x: bounds.left + (rtl ? box.width - x : x),
					y: bounds.top + rect.y - scrollTop + rect.height / 2,
				},
			})
		},
	})

	// The bar's title: the years the library spans
	const span = count > 0 ? yearSpan(years[0]!.year, years[count - 1]!.year, i18n.language) : null
	useLayoutEffect(() => setSection(span), [span, setSection])
	useEffect(() => {
		// (Again once the view it replaced has cleared its own title)
		setSection(span)
		return () => setSection((current) => (current === span ? null : current))
	}, [span, setSection])

	// Where the eye is, for the level this one is left for
	useEffect(() => {
		const focus = () => {
			const {layout} = latest.current
			const at = layout && yearAtTop(layout, scrolled.current.top)
			const year = at === undefined ? undefined : latest.current.years[at]
			const newest = year?.months[0]?.key
			if (!year || newest === undefined) return undefined
			const kept = sticky.current !== undefined && yearOf(sticky.current) === year.year ? sticky.current : newest
			return {month: kept, scrollTop: scrolled.current.top}
		}
		travel.focus = focus
		return () => {
			if (travel.focus === focus) travel.focus = null
		}
	}, [travel, scrolled])
	const latest = useRef({layout, years, box})
	latest.current = {layout, years, box}

	// The year at the middle of the screen is the one whose covers are read
	// first: asked whenever a read is about to be sent, so a list scrolled
	// while its covers are still coming is read around where it now is
	useEffect(
		() =>
			watchCoverFocus(() => {
				const {layout, years, box} = latest.current
				const at = layout && box ? yearAtMiddle(layout, scrolled.current.top, box.height) : undefined
				const year = at === undefined ? undefined : years[at]
				return year && monthKeyFor(year.year, 7)
			}),
		[scrolled],
	)

	// Focus follows the arrows: the card is brought clear of the bar and the
	// dock, mounted if it was not, and then focused
	const pendingFocus = useRef<number | undefined>(undefined)
	const trailing = useDockClearance()
	useLayoutEffect(() => {
		const index = pendingFocus.current
		const scroller = scrollerRef.current
		if (index === undefined || !scroller) return
		const link = scroller.querySelector<HTMLElement>(`[data-card="${index}"]`)
		if (!link) return
		pendingFocus.current = undefined
		link.focus({preventScroll: true})
	})
	const onKeyDown = (event: KeyboardEvent) => {
		const scroller = scrollerRef.current
		if (!layout || !scroller || event.metaKey || event.ctrlKey || event.altKey) return
		// Two across (a short window, a phone on its side), left and right go
		// from one card to the other: they skim a card only where it has the row
		// to itself (see YearCard)
		const rtl = paired && getComputedStyle(scroller).direction === 'rtl'
		const across: Record<string, CardMove> = paired
			? {ArrowLeft: rtl ? 'next' : 'previous', ArrowRight: rtl ? 'previous' : 'next'}
			: {}
		const move = MOVES[event.key] ?? across[event.key]
		if (!move) return
		const from = Number((event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset.card ?? active ?? 0)
		const to = yearNeighbor(layout, from, move)
		event.preventDefault()
		if (to === undefined) return
		revealCard(scroller, yearRect(layout, to), {first: layout.inset, clear: frame.fadeTo, trailing: trailing + 8})
		setActive(to)
		pendingFocus.current = to
	}

	const paired = (layout?.columns ?? 1) > 1
	const [announcement, setAnnouncement] = useState('')
	const tabbable = active ?? 0
	// (The run of cards is the last layout's until this one has been placed:
	// see cardsToDraw)
	const indices = cardsToDraw(range, active, count)

	return (
		<CardsAtRest value={atRest}>
			{/* What a key skimmed to, said politely. Outside the scroller, and
			    before it: a box that only a screen reader sees is still a box, and
			    after the list it stood below everything, where it gave the whole
			    sheet somewhere to scroll to. */}
			<div aria-live='polite' className='sr-only top-0'>
				{announcement}
			</div>
			<FadedScroller ref={scrollerRef} frame={frame} className='touch-pan-y' onScroll={onScroll}>
				{layout && box && (
					<div
						role='list'
						aria-label={t('photos-actions.zoom.years')}
						className='relative'
						style={{height: layout.total, marginInlineStart: box.start, marginInlineEnd: box.end}}
						onKeyDown={onKeyDown}
						onFocus={(event) => {
							const index = (event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset.card
							if (index !== undefined) setActive(Number(index))
						}}
					>
						{indices.map((index) => {
							const rect = yearRect(layout, index)
							return (
								<YearCard
									key={years[index]!.year}
									year={years[index]!.year}
									x={rect.x}
									y={rect.y}
									width={rect.width}
									height={rect.height}
									mode={layout.mode}
									radius={layout.radius}
									index={index}
									tabbable={index === tabbable}
									read={index >= near.start && index <= near.end}
									skimKeys={!paired}
									onAnnounce={setAnnouncement}
									onPrefetch={onPrefetch}
								/>
							)
						})}
					</div>
				)}
			</FadedScroller>
		</CardsAtRest>
	)
}
