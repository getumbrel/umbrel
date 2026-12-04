import {useReducedMotion} from 'motion/react'
import {useCallback, useEffect, useRef, useState, type PointerEvent} from 'react'

import {coverPosition} from '@/features/photos/components/timeline-cards/card-photo'
import {
	INTENT_MS,
	intentReached,
	monthUnder,
	nearestMonth,
	passingOver,
	stepMonth,
	type YearMonths,
} from '@/features/photos/components/timeline-cards/skim'
import type {Cover} from '@/features/photos/components/timeline-cards/types'
import {itemThumbnailUrl} from '@/features/photos/hooks/use-items'
import {useHttpUrlAuthorizer} from '@/modules/auth/http-url-authorizer'

// A frame of the skim takes the hero over in this long: all but a cut, since
// the picture is following a hand, with just enough of a blend that a slow
// pass reads as one picture giving way to the next rather than as a flicker.
// A frame asked for while one is still coming in takes over from it at once,
// so a fast sweep is a run of cuts.
const FRAME_MS = 70
// Leaving, the hero goes back to the year's own photo in this long
const LEAVE_MS = 220
// A month rested on this long is sharpened to the hero's own rendition, and
// its photos are asked for (it is the one most likely to be opened)
const REST_MS = 250

type Frame = {image: HTMLImageElement; url: string; ready: boolean; position: string; sharp?: HTMLImageElement}

// Whether a `pointermove` is the pointer moving. A card scrolled under a
// pointer that is not moving is sent one too, by the browser, to tell it the
// pointer is now over it: the pointer is where it was. Told apart by where
// the pointer is, which every browser says, and not by how far the event says
// it moved, which not every one does. One listener for the page, ahead of
// every card's own, and only while there is a card to skim.
const pointer = {x: Number.NaN, y: Number.NaN, moved: new WeakSet<Event>(), cards: 0}
const trackPointer = (event: globalThis.PointerEvent) => {
	if (event.clientX !== pointer.x || event.clientY !== pointer.y) {
		// (The first one heard says nothing either way: there is nowhere it was)
		if (!Number.isNaN(pointer.x)) pointer.moved.add(event)
		pointer.x = event.clientX
		pointer.y = event.clientY
	}
}
function watchPointer() {
	if (pointer.cards++ === 0) window.addEventListener('pointermove', trackPointer, {capture: true, passive: true})
	return () => {
		if (--pointer.cards > 0) return
		window.removeEventListener('pointermove', trackPointer, {capture: true})
		pointer.x = pointer.y = Number.NaN
	}
}

// The skim: a mouse moved across a year's hero shows that year month by
// month, each month's own cover taking the hero over as the pointer comes to
// it. Nothing is rendered per pointer move: the pictures are two <img> layers
// over the hero that this writes to directly, and React hears only that the
// month under the pointer has changed (at most eleven times across a card),
// which is what the segments, the chip and the link are drawn from.
//
// It answers a pointer that has really come to the card (see intentReached)
// and only `pointermove`: cards scrolled under a resting pointer do nothing.
// The arrow keys skim too, on a focused card (`step`).
export function useSkim({
	months,
	coverOf,
	pad,
	sharp,
	onRest,
}: {
	// How many items each calendar month of the year holds
	months: YearMonths
	// The cover of a calendar month (0 to 11), when it is known
	coverOf: (month: number) => Cover | undefined
	// The hero's side padding, which the months are spread within
	pad: number
	// Whether the hero is large enough to want the 1280
	sharp: boolean
	onRest?: (month: number) => void
}) {
	const reduceMotion = useReducedMotion() ?? false
	const authorize = useHttpUrlAuthorizer()
	// The pointer has really come to the card: its chips and segments show
	const [engaged, setEngaged] = useState(false)
	// The month the hero is showing in place of the year's own photo
	const [month, setMonth] = useState<number>()
	const heroRef = useRef<HTMLElement>(null)
	const layers = useRef<[HTMLImageElement | null, HTMLImageElement | null]>([null, null])
	const state = useRef({
		origin: null as {x: number; y: number; at: number} | null,
		// The move before this one, while the pointer has not yet come to the card
		before: null as {x: number; y: number; at: number} | null,
		last: null as {x: number; overHero: boolean} | null,
		timer: 0,
		rest: 0,
		engaged: false,
		month: undefined as number | undefined,
		// Which layer is on top, and whether either is showing anything
		top: 0 as 0 | 1,
		showing: false,
		frames: new Map<number, Frame>(),
	})
	const latest = useRef({months, coverOf, pad, sharp, onRest, reduceMotion, authorize})
	latest.current = {months, coverOf, pad, sharp, onRest, reduceMotion, authorize}

	// One frame over the hero, the one before it left beneath
	const show = useCallback((frame: Frame, image: HTMLImageElement = frame.image) => {
		const current = state.current
		const [a, b] = layers.current
		if (!a || !b) return
		const above = current.top === 0 ? b : a
		const below = current.top === 0 ? a : b
		for (const animation of below.getAnimations()) animation.finish()
		for (const animation of above.getAnimations()) animation.cancel()
		below.style.opacity = current.showing ? '1' : '0'
		below.style.zIndex = '1'
		above.style.zIndex = '2'
		above.src = image.src
		above.style.objectPosition = frame.position
		above.style.opacity = '1'
		if (!latest.current.reduceMotion)
			above.animate([{opacity: 0}, {opacity: 1}], {duration: FRAME_MS, easing: 'linear'})
		current.top = current.top === 0 ? 1 : 0
		current.showing = true
	}, [])

	// Back to the year's own photo
	const hide = useCallback(() => {
		const current = state.current
		if (!current.showing) return
		current.showing = false
		for (const layer of layers.current) {
			if (!layer) continue
			const from = getComputedStyle(layer).opacity
			for (const animation of layer.getAnimations()) animation.cancel()
			layer.style.opacity = '0'
			if (!latest.current.reduceMotion && from !== '0') {
				layer.animate([{opacity: from}, {opacity: 0}], {duration: LEAVE_MS, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)'})
			}
		}
	}, [])

	// Every month's frame, asked for once the pointer has come to this card:
	// twelve small requests at most, and only for a card someone is skimming
	const preload = useCallback(() => {
		const current = state.current
		for (let index = 0; index < 12; index++) {
			const cover = latest.current.coverOf(index)
			if (!cover) continue
			const url = latest.current.authorize(itemThumbnailUrl(cover.id, 512))
			if (!url || current.frames.get(index)?.url === url) continue
			const image = new Image()
			image.decoding = 'async'
			const frame: Frame = {image, url, ready: false, position: coverPosition(cover)}
			current.frames.set(index, frame)
			image.src = url
			// A frame that fails is never shown: the picture before it holds
			image.decode().then(
				() => {
					frame.ready = true
					// The pointer got here first: the picture follows now
					if (current.month === index && current.frames.get(index) === frame) show(frame)
				},
				() => undefined,
			)
		}
	}, [show])

	const go = useCallback(
		(next: number | undefined) => {
			const current = state.current
			if (next === current.month) return
			current.month = next
			window.clearTimeout(current.rest)
			setMonth(next)
			if (next === undefined) return hide()
			// (A month whose cover was not known when the pointer came to the card,
			// a year still being read, is asked for now that it is)
			if (!current.frames.has(next)) preload()
			const frame = current.frames.get(next)
			// One that has not arrived: the segments and the chip follow, the picture holds
			if (frame?.ready) show(frame)
			current.rest = window.setTimeout(() => {
				if (current.month !== next) return
				latest.current.onRest?.(next)
				const cover = latest.current.coverOf(next)
				const resting = current.frames.get(next)
				if (!latest.current.sharp || !cover || !resting?.ready || resting.sharp) return
				const url = latest.current.authorize(itemThumbnailUrl(cover.id, 1280))
				if (!url) return
				const image = new Image()
				image.decoding = 'async'
				resting.sharp = image
				image.src = url
				image.decode().then(
					() => {
						// Sharper, not different: no blend
						const layer = layers.current[current.top]
						if (current.month === next && layer && current.showing) layer.src = image.src
					},
					() => undefined,
				)
			}, REST_MS)
		},
		[hide, preload, show],
	)

	const engage = useCallback(() => {
		const current = state.current
		if (current.engaged) return
		current.engaged = true
		setEngaged(true)
		preload()
	}, [preload])

	const disengage = useCallback(() => {
		const current = state.current
		window.clearTimeout(current.timer)
		current.origin = null
		current.before = null
		current.last = null
		go(undefined)
		if (current.engaged) {
			current.engaged = false
			setEngaged(false)
		}
		// The frames go with the pointer (the browser's cache keeps their bytes)
		current.frames.clear()
	}, [go])

	// The month under a point across the hero: what a click there opens. Read
	// from where the hero is laid out, not from where a press has it: a card
	// gives a little under a press (see YearCard), and measured as it gave, the
	// same point was a month on when the click came than when the chip named it.
	const monthAt = useCallback((clientX: number) => {
		const hero = heroRef.current
		const item = hero?.closest<HTMLElement>('[role="listitem"]')
		if (!hero || !item) return undefined
		const left = item.getBoundingClientRect().left + hero.offsetLeft
		const rtl = getComputedStyle(hero).direction === 'rtl'
		const under = monthUnder({x: clientX - left, width: hero.offsetWidth, pad: latest.current.pad, rtl})
		return nearestMonth(latest.current.months, under)
	}, [])

	const follow = useCallback(() => {
		const {last} = state.current
		if (!last) return
		go(last.overHero ? monthAt(last.x) : undefined)
	}, [go, monthAt])

	const onPointerMove = useCallback(
		(event: PointerEvent<HTMLElement>) => {
			// A finger has no hover; and a move that went nowhere is the browser
			// telling a card it has been scrolled under the pointer
			if (event.pointerType !== 'mouse' || !pointer.moved.has(event.nativeEvent)) return
			const current = state.current
			const now = {x: event.clientX, y: event.clientY, at: event.timeStamp}
			current.last = {x: event.clientX, overHero: heroRef.current?.contains(event.target as Node) ?? false}
			if (!current.engaged) {
				// A pointer passing over the card on its way somewhere else has not
				// come to it: its coming is counted from where it slows
				const passing = current.before !== null && passingOver(current.before, now)
				current.before = now
				if (!current.origin || passing) {
					current.origin = now
					window.clearTimeout(current.timer)
					current.timer = window.setTimeout(() => {
						engage()
						follow()
					}, INTENT_MS)
					return
				}
				if (!intentReached(current.origin, now)) return
				window.clearTimeout(current.timer)
				engage()
			}
			follow()
		},
		[engage, follow],
	)

	// A card that was opened goes as it was pressed: the level it is on is
	// taken out of the pointer's reach as it leaves (see LevelStage), which the
	// browser tells the card as the pointer leaving it, and the keyboard's focus
	// goes on to what it opened. Neither is the user turning away, and the
	// month that was pressed stays on the card until the card has gone.
	const leave = useCallback(() => {
		const hero = heroRef.current
		if (hero && getComputedStyle(hero).pointerEvents === 'none') return
		disengage()
	}, [disengage])

	// The arrow keys, on a focused card: a month at a time, through the ones that hold photos
	const step = useCallback(
		(by: 1 | -1) => {
			const next = stepMonth(latest.current.months, state.current.month, by)
			if (next === undefined) return state.current.month
			engage()
			go(next)
			return next
		},
		[engage, go],
	)

	useEffect(() => watchPointer(), [])
	// Covers that arrive while the card is being skimmed (a year still being
	// read) join it as they come: preload asks only for what it has not
	useEffect(() => {
		if (state.current.engaged) preload()
	})
	useEffect(() => {
		const current = state.current
		return () => {
			window.clearTimeout(current.timer)
			window.clearTimeout(current.rest)
			current.frames.clear()
		}
	}, [])

	return {heroRef, layers, engaged, month, monthAt, step, clear: disengage, leave, onPointerMove}
}
