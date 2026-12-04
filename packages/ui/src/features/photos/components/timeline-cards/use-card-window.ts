import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {useLocation} from 'react-router-dom'

import {noteListingWidth} from '@/features/photos/components/actions-bar/zoom-slider'
import {attachPinch} from '@/features/photos/components/listing/pinch'
import type {CardBox, CardRange} from '@/features/photos/components/timeline-cards/card-rows'
import {usePhotosView} from '@/features/photos/components/view-context'
import {useIsMobile} from '@/hooks/use-is-mobile'
import {useDockClearance} from '@/modules/desktop/dock'

// What a view says once it is laid out where it was to open: where on screen
// (in the window's px) the card it landed on is, for the stage to open out of
export type Ready = {origin?: {x: number; y: number}}

// On desktop the cards end where the actions bar does (its last pill), so the
// bar and the cards share both verticals and the scrollbar keeps a lane of
// its own: the listing runs 40px past its column from lg and 60px from xl
// (see ListingSurface), and the bar ends 20px short of the column at lg and
// level with it at xl (see ActionsBar): 60px either way. Below that the
// gutters are the ones the grid's date headers keep (--umbrel-photos-gutter).
const DESKTOP_END_GUTTER = 60
// Past the last card, above the dock
const TRAILING = 20
// The list counts as moving until it has been still this long
const REST_MS = 150
const NO_CARDS: CardRange = {start: 0, end: -1}

type Box = {width: number; height: number; start: number; end: number}

// The scrolling window both card views are: the box measured before paint,
// the layout for it, the scroll position it opens at (set in the commit that
// first draws it, so it is never seen anywhere else), the run of cards near
// what is on screen, and what a card view leaves alone: a pinch or
// Ctrl + wheel is swallowed (it would zoom the page), and so is Select all.
export function useCardWindow<L extends {total: number}, Anchor = never>({
	level,
	inset,
	landing,
	build,
	visible,
	overscan = 1,
	near: nearBy,
	open,
	keep,
	onPlaced,
	onScrolled,
}: {
	level: 'years' | 'months'
	// Where the first card starts, and where a card landed on is put (see CardBox)
	inset: number
	landing: number
	// The layout for a box (stable: it is what the layout is memoised on)
	build: (box: CardBox) => L
	visible: (layout: L, scrollTop: number, height: number, overscan: number) => CardRange
	// How far past what is on screen cards are mounted, in screens: a scroll
	// arrives on cards that are already there
	overscan?: number
	// … and how far past it cards count as near (`near`, below): for what a
	// card only does once it is nearly on screen, like asking for its covers
	near?: number
	// Where the view opens, once
	open: (layout: L, height: number) => number
	// Where it stays when its layout changes: `resized` when the box it is
	// drawn in did (the card at the top stays at the top), otherwise what it
	// holds did, under a box that has not moved (the card the eye is on stays
	// exactly where it is). It may say which card it held on to (`anchor`):
	// while the list has not been scrolled since, the next change of the box is
	// given it back as `held`, so that a window resized twice holds on to one
	// card through both, and not to whichever the first resize left at the top.
	keep: (
		was: L,
		now: L,
		scrollTop: number,
		height: number,
		resized: boolean,
		held: Anchor | undefined,
	) => number | {top: number; anchor: Anchor}
	// It has been placed for the first time
	onPlaced: (layout: L, scrollTop: number, box: Box) => void
	onScrolled?: (layout: L, scrollTop: number) => void
}) {
	const {
		levels: {travel},
	} = usePhotosView()
	const isMobile = useIsMobile()
	const trailing = useDockClearance() + TRAILING
	const entry = `${useLocation().key}:${level}`
	const scrollerRef = useRef<HTMLDivElement>(null)
	const [box, setBox] = useState<Box | null>(null)
	useLayoutEffect(() => {
		const scroller = scrollerRef.current
		if (!scroller) return
		const measure = () => {
			const gutter = Number.parseFloat(getComputedStyle(scroller).getPropertyValue('--umbrel-photos-gutter')) || 0
			const next = {
				width: scroller.clientWidth,
				height: scroller.clientHeight,
				start: isMobile ? gutter : 0,
				end: isMobile ? gutter : DESKTOP_END_GUTTER,
			}
			setBox((was) =>
				was &&
				was.width === next.width &&
				was.height === next.height &&
				was.start === next.start &&
				was.end === next.end
					? was
					: next,
			)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(scroller)
		return () => observer.disconnect()
	}, [isMobile])

	// The zoom is idle over the cards, and keeps the place the grid would give
	// it at this width (see ZoomSlider)
	const boxWidth = box?.width ?? 0
	useEffect(() => {
		if (boxWidth > 0) noteListingWidth(boxWidth)
	}, [boxWidth])

	const layout = useMemo(
		() =>
			box && box.width > 0 && box.height > 0
				? build({width: Math.max(0, box.width - box.start - box.end), height: box.height, inset, landing, trailing})
				: undefined,
		[box, build, inset, landing, trailing],
	)
	const [range, setRange] = useState<CardRange>(NO_CARDS)
	const [near, setNear] = useState<CardRange>(NO_CARDS)
	const scrolled = useRef({top: 0, at: 0})
	// Everything a layout is drawn to but what it holds
	const drawnIn = box ? `${box.width}:${box.height}:${box.start}:${box.end}:${inset}:${landing}:${trailing}` : ''
	const latest = useRef({layout, box, drawnIn, visible, overscan, nearBy, open, keep, onPlaced, onScrolled, entry})
	latest.current = {layout, box, drawnIn, visible, overscan, nearBy, open, keep, onPlaced, onScrolled, entry}

	const look = useCallback(
		(top: number) => {
			const {layout, box, visible, overscan, nearBy, onScrolled, entry} = latest.current
			if (!layout || !box) return
			scrolled.current.top = top
			travel.entries.set(entry, top)
			const next = visible(layout, top, box.height, box.height * overscan)
			setRange((was) => (was.start === next.start && was.end === next.end ? was : next))
			if (nearBy !== undefined) {
				const close = visible(layout, top, box.height, box.height * nearBy)
				setNear((was) => (was.start === close.start && was.end === close.end ? was : close))
			}
			onScrolled?.(layout, top)
		},
		[travel],
	)

	// Placed before it is painted: where it opens the first time, and where
	// it stays whenever its layout has changed since (see `keep`)
	const placed = useRef<{layout: L; drawnIn: string} | undefined>(undefined)
	// The card a change of the box held on to, and where that left the list
	const holding = useRef<{anchor: Anchor; top: number} | undefined>(undefined)
	useLayoutEffect(() => {
		const scroller = scrollerRef.current
		const {box, drawnIn, open, keep, onPlaced} = latest.current
		if (!layout || !scroller || !box) return
		const was = placed.current
		placed.current = {layout, drawnIn}
		let top: number
		if (was) {
			const resized = was.drawnIn !== drawnIn
			const {current: hold} = holding
			const held = resized && hold && Math.abs(scroller.scrollTop - hold.top) < 1 ? hold.anchor : undefined
			const kept = keep(was.layout, layout, scroller.scrollTop, box.height, resized, held)
			top = typeof kept === 'number' ? kept : kept.top
			holding.current = undefined
			// (Not written when it is where it already is: a write, even of the
			// same number, ends a scroll that is still gliding)
			if (Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top
			if (typeof kept !== 'number') holding.current = {anchor: kept.anchor, top: scroller.scrollTop}
		} else {
			top = open(layout, box.height)
			if (Math.abs(scroller.scrollTop - top) >= 0.5) scroller.scrollTop = top
		}
		look(scroller.scrollTop)
		if (!was) onPlaced(layout, scroller.scrollTop, box)
	}, [layout, look])

	const onScroll = useCallback(() => {
		const scroller = scrollerRef.current
		if (!scroller) return
		scrolled.current.at = performance.now()
		look(scroller.scrollTop)
	}, [look])

	const atRest = useCallback(() => performance.now() - scrolled.current.at > REST_MS, [])

	// A pinch, Safari's trackpad gestures and Ctrl / ⌘ + wheel are taken and do
	// nothing: there is no zoom here, and left to the browser they zoom the page
	useEffect(() => {
		const scroller = scrollerRef.current
		if (!scroller) return
		return attachPinch(scroller, {start() {}, move() {}, end() {}})
	}, [])

	// Select all selects nothing here (nothing on a card view can be), and
	// must not select the page's text either
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			if (event.key !== 'a' || !(event.metaKey || event.ctrlKey)) return
			const target = event.target as Element
			if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
			const layer = target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
			if (layer && !layer.contains(scrollerRef.current)) return
			event.preventDefault()
		}
		window.addEventListener('keydown', onKey, {capture: true})
		return () => window.removeEventListener('keydown', onKey, {capture: true})
	}, [])

	return {scrollerRef, box, layout, range, near, onScroll, atRest, scrolled}
}

// Brings a card clear of the bar above and the dock below, if it is under
// either. A card of the first row brings the list to its top; any other comes
// no further out from under the bar than `clear`.
export function revealCard(
	scroller: HTMLElement,
	rect: {y: number; height: number},
	{first, clear, trailing}: {first: number; clear: number; trailing: number},
) {
	const top = scroller.scrollTop
	if (rect.y <= first) scroller.scrollTop = 0
	else if (rect.y < top + clear) scroller.scrollTop = rect.y - clear
	else if (rect.y + rect.height > top + scroller.clientHeight - trailing)
		scroller.scrollTop = rect.y + rect.height - (scroller.clientHeight - trailing)
}
