import {Fragment, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent} from 'react'
import {useTranslation} from 'react-i18next'

import {FadedScroller} from '@/features/photos/components/listing/faded-scroller'
import type {Frame} from '@/features/photos/components/listing/surface'
import {yearOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {HEADER_HEIGHT} from '@/features/photos/components/listing/timeline-rows'
import type {LibraryCalendar} from '@/features/photos/components/timeline-cards/calendar'
import {CardsAtRest} from '@/features/photos/components/timeline-cards/card-photo'
import {
	cardsToDraw,
	headersVisible,
	monthAtMiddle,
	monthAtTop,
	monthNeighbor,
	monthRect,
	monthScrollTop,
	monthsLayout,
	monthsVisible,
	placeAfter,
	sectionNamedAt,
	sectionOf,
	sectionScrollTop,
	type CardBox,
	type CardMove,
	type MonthsLayout,
} from '@/features/photos/components/timeline-cards/card-rows'
import type {Arrive} from '@/features/photos/components/timeline-cards/level'
import {MonthCards} from '@/features/photos/components/timeline-cards/month-card'
import {revealCard, useCardWindow, type Ready} from '@/features/photos/components/timeline-cards/use-card-window'
import {watchCoverFocus} from '@/features/photos/components/timeline-cards/use-year-record'
import {usePhotosView} from '@/features/photos/components/view-context'
import {useDockClearance} from '@/modules/desktop/dock'

// The Library as months: one card a month that holds photos (see MonthCard),
// under its year, newest first. A year is a section under a header drawn as
// the grid draws its own, and the year at the top hands its title to the bar
// as the grid's sections do: a card says only "December", and its year is
// never out of sight.
//
// Each year is a list of links to a screen reader, under its year as a
// heading; the whole has one tab stop, and the arrows move between the cards
// in two dimensions.
//
// Cards are mounted half a screen past what is on it either way: under thirty
// at the most on a desktop. A whole screen each way was a third as many
// again, for cards a scroll had not yet come near.
const OVERSCAN = 0.5

export function MonthsView({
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
	const {t} = useTranslation()
	const {
		setSection,
		levels: {travel},
	} = usePhotosView()
	// Every month in the order its card comes, and how many each year has. The
	// same lists for as long as the library holds the same months: a photo
	// landing in one of them is a new calendar, and no reason to lay the cards
	// out again.
	const listed = useMemo(
		() => ({
			months: calendar.years.flatMap((year) => year.months.map((month) => month.key)),
			years: calendar.years.map((year) => ({year: year.year, months: year.months.length})),
		}),
		[calendar],
	)
	const [order, setOrder] = useState(listed)
	// The card the Tab key stops at, and the arrows move from
	const [active, setActive] = useState<number>()
	if (
		order !== listed &&
		(order.months.length !== listed.months.length || order.months.some((key, index) => key !== listed.months[index]))
	) {
		setOrder(listed)
		// (The same month's card, wherever it now comes in the run)
		if (active !== undefined) setActive(placeAfter(active, order.months, listed.months))
	}
	const {months, years} = order
	const [opening] = useState(arrive)
	// The month's place in the run of cards: its own, or when the library
	// holds nothing that month, the nearest month it does
	const indexOf = useCallback(
		(month: MonthKey) => {
			let best = 0
			for (let index = 1; index < months.length; index++) {
				if (Math.abs(months[index]! - month) < Math.abs(months[best]! - month)) best = index
			}
			return best
		},
		[months],
	)
	// The month the view was opened on: what it gives back when it is left
	// with that month's row still at the top, so Days finds its own place again
	const sticky = useRef(opening.month)

	const handoff = frame.handoff
	// (Each layout remembers which months it was of: see `keep`)
	const monthsOf = useRef(new WeakMap<MonthsLayout, readonly MonthKey[]>()).current
	const build = useCallback(
		(box: CardBox) => {
			const layout = monthsLayout({...box, handoff, years})
			monthsOf.set(layout, months)
			return layout
		},
		[handoff, years, months, monthsOf],
	)
	const open = useCallback(
		(layout: MonthsLayout, height: number) => {
			if (opening.restore !== undefined) return opening.restore
			if (opening.month === undefined || layout.count === 0) return 0
			const index = indexOf(opening.month)
			return opening.whole
				? sectionScrollTop(layout, sectionOf(layout, index), height)
				: monthScrollTop(layout, index, height)
		},
		[opening, indexOf],
	)
	const keep = useCallback(
		(
			was: MonthsLayout,
			now: MonthsLayout,
			scrollTop: number,
			height: number,
			resized: boolean,
			held: MonthKey | undefined,
		) => {
			const at = monthAtTop(was, scrollTop)
			if (scrollTop <= 0 || at === undefined || now.count === 0) return 0
			// The same month's card, wherever it now comes in the run (or, when it
			// has gone, the nearest month that is still there). A window being
			// resized holds on to the month it first held on to: rows of another
			// width start on other months, and taking the first of each new row
			// in turn walked the list a row away, there and back.
			const key = held ?? monthsOf.get(was)?.[at]
			const after = monthsOf.get(now)
			let index = Math.min(at, now.count - 1)
			if (key !== undefined && after) {
				for (let other = 0; other < after.length; other++) {
					if (Math.abs(after[other]! - key) < Math.abs(after[index]! - key)) index = other
				}
			}
			// A month came or went under a box that has not moved: the card the
			// eye is on stays exactly where it is
			if (!resized)
				return Math.max(0, Math.min(scrollTop + monthRect(now, index).y - monthRect(was, at).y, now.total - height))
			return key === undefined
				? monthScrollTop(now, index, height)
				: {top: monthScrollTop(now, index, height), anchor: key}
		},
		[monthsOf],
	)

	// The year at the top: the last whose header has reached the hand-off,
	// where its title sits exactly where the bar's does
	const [current, setCurrent] = useState<number>()
	const {scrollerRef, box, layout, range, onScroll, atRest, scrolled} = useCardWindow({
		level: 'months',
		inset: frame.inset,
		landing: frame.fadeTo,
		build,
		visible: monthsVisible,
		overscan: OVERSCAN,
		open,
		keep,
		onScrolled: (layout, scrollTop) => {
			const section = layout.sections[sectionNamedAt(layout, scrollTop)]
			setCurrent(section?.year)
		},
		onPlaced: (layout, scrollTop, box) => {
			// The card it landed on: the one that had been opened, when it is come back to as it was
			const on = opening.restore === undefined ? opening.month : (opening.back ?? opening.month)
			const landed = on === undefined ? (monthAtTop(layout, scrollTop) ?? 0) : indexOf(on)
			setActive(landed)
			pendingFocus.current = opening.focus ? landed : undefined
			const scroller = scrollerRef.current
			if (!scroller || on === undefined || (opening.whole && opening.restore === undefined) || layout.count === 0)
				return onReady({})
			const rect = monthRect(layout, landed)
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

	const title = current === undefined ? null : String(current)
	useLayoutEffect(() => setSection(title), [title, setSection])
	useEffect(() => {
		// (Again once the view it replaced has cleared its own title)
		setSection(title)
		return () => setSection((shown) => (shown === title ? null : shown))
	}, [title, setSection])

	// Where the eye is, for the level this one is left for: the first month of
	// the row at the top — or the one it was opened on, while that is in the row
	const latest = useRef({layout, months, box})
	latest.current = {layout, months, box}
	// The month at the middle of the screen is the one whose year's covers are
	// read first: asked whenever a read is about to be sent, so a list scrolled
	// while its covers are still coming is read around where it now is
	useEffect(
		() =>
			watchCoverFocus(() => {
				const {layout, months, box} = latest.current
				const at = layout && box ? monthAtMiddle(layout, scrolled.current.top, box.height) : undefined
				return at === undefined ? undefined : months[at]
			}),
		[scrolled],
	)
	useEffect(() => {
		const focus = () => {
			const {layout, months} = latest.current
			const at = layout && monthAtTop(layout, scrolled.current.top)
			if (!layout || at === undefined) return undefined
			const section = layout.sections[sectionOf(layout, at)]!
			const row = months.slice(at, Math.min(section.start + section.count, at + layout.columns))
			const kept = sticky.current !== undefined && row.includes(sticky.current) ? sticky.current : months[at]!
			return {month: kept, scrollTop: scrolled.current.top}
		}
		travel.focus = focus
		return () => {
			if (travel.focus === focus) travel.focus = null
		}
	}, [travel, scrolled])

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
		const rtl = getComputedStyle(scroller).direction === 'rtl'
		const moves: Record<string, CardMove> = {
			ArrowUp: 'up',
			ArrowDown: 'down',
			ArrowLeft: rtl ? 'next' : 'previous',
			ArrowRight: rtl ? 'previous' : 'next',
			Home: 'first',
			End: 'last',
		}
		const move = moves[event.key]
		if (!move) return
		const from = Number((event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset.card ?? active ?? 0)
		const to = monthNeighbor(layout, from, move)
		event.preventDefault()
		if (to === undefined) return
		// A year's first row comes as far out from under the bar as it is when
		// the year is landed on, its title in the bar (so moving along that row
		// moves nothing); any other row comes clear of the bar altogether, its
		// ring whole
		const section = layout.sections[sectionOf(layout, to)]!
		const clear =
			to - section.start < layout.columns ? Math.min(frame.fadeTo, frame.handoff + HEADER_HEIGHT - 1) : frame.fadeTo
		revealCard(scroller, monthRect(layout, to), {first: layout.inset, clear, trailing: trailing + 8})
		setActive(to)
		pendingFocus.current = to
	}

	const tabbable = active ?? 0
	// (The run of cards is the last layout's until this one has been placed:
	// see cardsToDraw)
	const indices = cardsToDraw(range, active, months.length)
	// … a year at a time: each year's cards read that year's record once
	const groups: {
		year: number
		cards: {month: MonthKey; index: number; x: number; y: number; width: number; height: number}[]
	}[] = []
	if (layout) {
		for (const index of indices) {
			const month = months[index]!
			const year = yearOf(month)
			let group = groups.find((candidate) => candidate.year === year)
			if (!group) groups.push((group = {year, cards: []}))
			group.cards.push({month, index, ...monthRect(layout, index)})
		}
	}
	// Headers near the screen, less the one whose title is in the bar
	const headers = layout && box ? headersVisible(layout, scrolled.current.top, box.height, box.height) : []
	// Every year with something to draw, newest first: its header, its cards, or both
	const sections = [...new Set([...headers.map((section) => section.year), ...groups.map((group) => group.year)])]
		.sort((a, b) => b - a)
		.map((year) => ({
			year,
			header: headers.find((section) => section.year === year && year !== current),
			cards: groups.find((group) => group.year === year)?.cards,
		}))

	return (
		<CardsAtRest value={atRest}>
			<FadedScroller ref={scrollerRef} frame={frame} className='touch-pan-y' onScroll={onScroll}>
				{layout && box && (
					<div
						role='group'
						aria-label={t('photos-actions.zoom.months')}
						className='relative'
						style={{height: layout.total, marginInlineStart: box.start, marginInlineEnd: box.end}}
						onKeyDown={onKeyDown}
						onFocus={(event) => {
							const index = (event.target as HTMLElement).closest<HTMLElement>('[data-card]')?.dataset.card
							if (index !== undefined) setActive(Number(index))
						}}
					>
						{/* A year is its heading and the list of its months: what a screen
						    reader moves through by heading, and counts as a list. (The
						    year at the top has its title in the bar, which is a heading
						    too, and its list says its year itself.) */}
						{sections.map(({year, header, cards}) => (
							<Fragment key={year}>
								{header && (
									<h2
										className='pointer-events-none absolute inset-x-0 flex items-end pb-2 text-17 leading-none font-semibold text-white/90'
										style={{top: header.top, height: HEADER_HEIGHT}}
									>
										{year}
									</h2>
								)}
								{cards && (
									<div role='list' aria-label={String(year)}>
										<MonthCards
											year={year}
											cards={cards}
											radius={layout.radius}
											compact={layout.compact}
											tabbable={tabbable}
											onPrefetch={onPrefetch}
										/>
									</div>
								)}
							</Fragment>
						))}
					</div>
				)}
			</FadedScroller>
		</CardsAtRest>
	)
}
