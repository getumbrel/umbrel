import {useReducedMotion} from 'motion/react'
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'
import {TbLoader} from 'react-icons/tb'
import {useLocation, useNavigationType} from 'react-router-dom'

import {GhostGrid} from '@/features/photos/components/listing/empty-screen'
import {useBarDrop, type Frame} from '@/features/photos/components/listing/surface'
import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {useTailPrefetch} from '@/features/photos/components/listing/time-rail/use-seek'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {CoversArriveBy} from '@/features/photos/components/timeline-cards/card-photo'
import {arrivalFor, formatAt, levelDepth, type Arrival} from '@/features/photos/components/timeline-cards/level'
import {MonthsView} from '@/features/photos/components/timeline-cards/months-view'
import type {Level} from '@/features/photos/components/timeline-cards/types'
import type {Ready} from '@/features/photos/components/timeline-cards/use-card-window'
import type {LevelTravel} from '@/features/photos/components/timeline-cards/use-level'
import {useLibraryCalendar} from '@/features/photos/components/timeline-cards/use-year-record'
import {YearsView} from '@/features/photos/components/timeline-cards/years-view'
import {
	PhotosViewScope,
	usePhotosView,
	type GridHandle,
	type PhotosViewScopeProps,
} from '@/features/photos/components/view-context'
import type {ItemFilter} from '@/features/photos/hooks/use-items'

// One level gives way to another in a single move: the one being left fades
// out as it moves toward the eye (going deeper) or away from it (going up),
// and at the same moment the one arriving fades in over it the same way,
// already where it should be. One dissolve, begun once and never stopped:
// nothing dims and waits, and the sheet is never empty between the two.
// Transform and opacity only, on the listing's own box: nothing of the bar
// above it is touched but its place (see the bar's ride, below).
//
// The level arriving is made first, unseen behind the one being left: laid
// out and scrolled to where it opens, its photographs asked for. The level
// being left begins to move at the press (on the compositor, so the work of
// making the next does not hold it up), which is the answer to it; it stays
// whole, and when the next says it is ready, a frame or two later on a device
// with time to spare, it fades as it goes on moving and the next comes in
// over it. So however long the next level takes to make, what is on screen
// meanwhile is the level being left, undimmed, and its move is one move.
const OUT_MS = 140
// … a card that was pressed is gone into a little longer: long enough to see
const THROUGH_OUT_MS = 170
// How long the level being left has been moving before it is expected to
// start fading: its move is this much longer than its fade
const LEAD_MS = 140
// It moves off gently and is slowing as it fades
const EASE_MOVE = 'cubic-bezier(0.3, 0.2, 0.2, 1)'
// A level that has not said it is ready this long after it was asked for (a
// grid waiting on a slow link) is not waited for: the one being left goes,
// and the wait is the grid's own (see SPINNER_AFTER_MS)
const HELD_FOR_MS = 350
const IN_MS = 240
const EASE = 'cubic-bezier(0.2, 0.8, 0.2, 1)'
// What is left fades late, so that it is under the level arriving for as
// long as that one is still thin, and the two together are never dim
const EASE_AWAY = 'cubic-bezier(0.4, 0, 0.8, 0.8)'
// How far the level being left grows as the eye goes into it, and how far
// back the one arriving starts; going up, each the other way about. A card
// that was pressed is gone into a little further. Small: it says which way,
// and a sheet of photographs made any larger is a great deal moving.
const NEAR = 1.02
// (The name of a level's fade among its animations: what `leave` takes over)
const FADE = 'photos-level-fade'
const FAR = 0.985
const THROUGH = 1.035
// With reduced motion a change of level is a short cross-fade and nothing else
const REDUCED_OUT_MS = 60
const REDUCED_IN_MS = 110
// A grid that is still waiting for its photos says so after this long
const SPINNER_AFTER_MS = 300
// Cards that are ready to come in are waited for this long at most for the
// photographs on their first screen, so they come in as photographs and not
// as colours (the level being left is moving meanwhile: see LEAD_MS)
const PHOTOS_WAIT_MS = 80
// A photograph that arrives within this long of its level being made is shown
// at once: it is part of the level arriving, not something arriving on it
const ARRIVING_MS = 320
// A second click this soon after the one that opened a card, in the same
// place, is the other half of a double click; so is any click the browser
// counts as a second this soon after a level changed
const DOUBLE_CLICK_MS = 500
const DOUBLE_CLICK_PX = 6

// How far below its pinned place the bar sits over a listing that it rides
// (see .umbrel-photos-actions in index.css, whose ride this mirrors: eased
// over twice the drop)
function barOffset(scroller: Element, drop: number) {
	if (drop <= 0) return 0
	return drop * (1 - bezier(0.3, 0.6, 0.6, 1, Math.min(1, Math.max(0, scroller.scrollTop / (drop * 2)))))
}
// y of a cubic-bezier timing function at x (Newton's method on x(t))
function bezier(x1: number, y1: number, x2: number, y2: number, x: number) {
	const at = (a: number, b: number, t: number) => 3 * a * t * (1 - t) ** 2 + 3 * b * t ** 2 * (1 - t) + t ** 3
	let t = x
	for (let step = 0; step < 8; step++) {
		const slope = 3 * x1 * (1 - t) * (1 - 3 * t) + 3 * x2 * t * (2 - 3 * t) + 3 * t ** 2
		if (Math.abs(slope) < 1e-6) break
		t = Math.min(1, Math.max(0, t - (at(x1, x2, t) - x) / slope))
	}
	return at(y1, y2, t)
}

type Shown = {
	level: Level
	at: string | undefined
	id: number
	arrival: Arrival
	// Until when a photograph that loads is part of the arrival (see ARRIVING_MS)
	warmUntil: number
}
type Move = {deeper: boolean; origin: {x: number; y: number} | null; through: boolean}

// The Library's three levels in one place: Years and Months as cards, Days
// as the grid, and the way from one to another. The level on screen follows
// the Library's level (see useLevelState) a beat behind: long enough for the
// one being left to fade out.
export function LevelStage({
	frame,
	filter,
	grid,
}: {
	frame: Frame
	// The Library's filter, as its grid is asked with it
	filter: ItemFilter
	// The grid, told where to open
	grid: (arrival: {
		key: string
		arriveAt?: {month: MonthKey; fraction?: number; exact?: {scrollTop: number; shape: string}}
		arriveBy: number
		onReady: () => void
	}) => ReactNode
}) {
	const {
		levels: {level, at, travel},
		setSection,
		setGrid,
	} = usePhotosView()
	const calendar = useLibraryCalendar()
	const reduceMotion = useReducedMotion() ?? false
	const drop = useBarDrop()
	const entryKey = useLocation().key
	const popped = useNavigationType() === 'POP'
	const prefetch = useTailPrefetch(filter)
	const boxRef = useRef<HTMLDivElement>(null)
	const atKey = at ? formatAt(at) : undefined
	const arrive = (id: number, focus = false, back?: MonthKey): Shown => ({
		level,
		at: atKey,
		id,
		arrival: {
			...arrivalFor({
				level,
				at,
				calendar,
				travel,
				entry: travel.entries.get(`${entryKey}:${level}`),
				grid: travel.grids.get(entryKey),
				popped,
			}),
			focus,
			back,
		},
		// (The level Photos opens on arrives as a listing always has)
		warmUntil: id === 0 ? 0 : performance.now() + ARRIVING_MS,
	})
	// The level on screen, the one being made behind it, and any that have
	// just given the stage up and are still fading out under the one that took
	// it (more than one, when levels are pressed through quickly)
	const [stage, setStage] = useState<{shown: Shown; next: Shown | null; leaving: Shown[]}>(() => ({
		shown: arrive(0),
		next: null,
		leaving: [],
	}))
	const {shown} = stage
	// The newest of them to have said it is on screen where it was to open
	const [readyId, setReadyId] = useState(-1)
	const run = useRef({
		phase: 'rest' as 'rest' | 'out' | 'hold' | 'in',
		// The level that has the stage (see `front`). Kept here as well as in
		// `stage`: the stage changes hands when a fade ends, outside any render,
		// and a render already under way then (the one a pill's press began)
		// would go by the level that had it before.
		shown,
		// The level being gone to, while the one on screen fades out
		next: null as Shown | null,
		move: null as Move | null,
		id: 0,
		// The level that has the stage: on screen, or about to come in
		front: 0,
		frontLevel: undefined as Level | undefined,
		ready: new Map<number, Ready>(),
		premount: 0,
		// Grids still fading out under the level that took the stage from them,
		// and the grid waiting for them to have gone before it is made
		gridsLeaving: 0,
		afterGrid: null as (() => void) | null,
		// The level on screen going (see `leave`): it has begun to; the level
		// arriving is no longer waited for
		going: false,
		overdue: false,
		due: 0,
		// How long its going takes, and how far it moves
		out: 0,
		to: 1,
		// The level whose first photographs were waited for, and whether they came
		photos: null as {id: number; done: boolean} | null,
		focused: false,
		// The bar, held where it was while the stage changes hands (see holdBar):
		// how far below its pin it is held, while it is
		ride: 0,
		barKeep: null as number | null,
	})
	const latest = useRef({reduceMotion, drop, frame})
	latest.current = {reduceMotion, drop, frame}
	// The history entry the level on screen was opened under
	const entries = useRef({shown: entryKey, now: entryKey})
	entries.current.now = entryKey

	// Each level's own box: what fades and zooms. One that is being made behind
	// another is unseen and untouchable until it comes in, and keeps out of the
	// bar's ride (see [data-photos-offstage] in index.css): the bar follows the
	// level on screen.
	const boxes = useRef(new Map<number, HTMLDivElement>()).current
	const boxRefs = useRef(new Map<number, (element: HTMLDivElement | null) => void>()).current
	const prepared = useRef(new WeakSet<HTMLDivElement>()).current
	const boxRefFor = (id: number) => {
		let ref = boxRefs.get(id)
		if (!ref) {
			ref = (element) => {
				if (!element) return void boxes.delete(id)
				boxes.set(id, element)
				// (Once: a ref is given its element again whenever React likes)
				if (id === 0 || prepared.has(element)) return
				prepared.add(element)
				element.style.opacity = '0'
				element.style.pointerEvents = 'none'
				if (run.current.front !== id) element.dataset.photosOffstage = ''
			}
			boxRefs.set(id, ref)
		}
		return ref
	}

	// What a level says of itself to the rest of Photos, its title and its
	// grid, goes through the stage: two levels are mounted for a moment, and
	// only the newer one's word counts. The one being left can no longer take
	// the title back as it goes, or leave its grid behind for the bar to size.
	// Where it says the eye is goes through the stage too, and there it is the
	// level that has the stage that is asked (see `focus`, below).
	const said = useRef(
		new Map<number, {section: string | null; grid: GridHandle | null; focus: LevelTravel['focus']}>(),
	).current
	const scopes = useRef(new Map<number, Pick<PhotosViewScopeProps, 'setSection' | 'setGrid' | 'travel'>>()).current
	const speaker = useRef(0)
	const scopeFor = (id: number) => {
		let scope = scopes.get(id)
		if (!scope) {
			const slot = {
				section: null as string | null,
				grid: null as GridHandle | null,
				focus: null as LevelTravel['focus'],
			}
			said.set(id, slot)
			const speak = (which: 'section' | 'grid') => {
				if (id < speaker.current) return
				if (id > speaker.current) {
					// A newer level speaks for the first time: all of what it says stands
					speaker.current = id
					if (which !== 'section') setSection(slot.section)
					if (which !== 'grid') setGrid(slot.grid)
				}
				if (which === 'section') setSection(slot.section)
				else setGrid(slot.grid)
			}
			scope = {
				setSection: (value) => {
					slot.section = typeof value === 'function' ? value(slot.section) : value
					speak('section')
				},
				setGrid: (handle) => {
					slot.grid = handle
					speak('grid')
				},
				// (The rest of what travels between levels is the Library's own)
				travel: {
					get focus() {
						return slot.focus
					},
					set focus(focus) {
						slot.focus = focus
					},
					get anchor() {
						return travel.anchor
					},
					set anchor(anchor) {
						travel.anchor = anchor
					},
					get origin() {
						return travel.origin
					},
					set origin(origin) {
						travel.origin = origin
					},
					memory: travel.memory,
					entries: travel.entries,
					grids: travel.grids,
				},
			}
			scopes.set(id, scope)
		}
		return scope
	}
	// Where the eye is, for a level chosen from the bar or a card opened to
	// open on: asked of the level that has the stage. Not of whichever was made
	// last, which may be one being made behind it and still to come in, unseen:
	// presses made one after another as levels change hands would each open
	// the next where that one was going, and not where the eye was.
	useEffect(() => {
		const focus = () => {
			const {front, shown} = run.current
			const own = said.get(front)?.focus
			if (own) {
				const focus = own()
				return focus && {...focus, level: shown.level}
			}
			// (One that has the stage before it has been drawn is where it is going)
			return shown.id === front && shown.arrival.month !== undefined
				? {month: shown.arrival.month, fraction: shown.arrival.fraction, level: shown.level}
				: undefined
		}
		travel.focus = focus
		return () => {
			if (travel.focus === focus) travel.focus = null
		}
	}, [travel, said])
	useEffect(() => {
		// (Those of levels that have gone)
		for (const id of scopes.keys()) {
			if (id === stage.shown.id || id === stage.next?.id || stage.leaving.some((left) => left.id === id)) continue
			scopes.delete(id)
			said.delete(id)
			boxRefs.delete(id)
			run.current.ready.delete(id)
		}
	}, [stage, scopes, said, boxRefs])

	// A card is opened by one click, and what it opens arrives under the
	// pointer that clicked: the second click of a double click (or a key held
	// down) would land on whichever photo had just come to be there, and open
	// it. The click that opened a card is remembered, and one that follows it
	// at once from the same place, or from the same key, is taken and dropped.
	// So is the second click of a double click made as a level changes for any
	// other reason (a pill, Back, Forward): its first fell on the level that
	// was going, and it would open the photo that arrived. That first click is
	// what is timed from, and not the change: a level can take longer to come
	// in than a double click takes, and the second click then came after the
	// change was over, and opened the photo all the same.
	const clicks = useRef({
		last: {x: 0, y: 0, key: false},
		opened: null as {at: number; x: number; y: number} | null,
		changed: -DOUBLE_CLICK_MS,
		// When a click last fell through a level that was going (it takes no
		// pointer while it goes, and the click lands on the stage itself)
		fell: -DOUBLE_CLICK_MS,
		held: false,
	})
	const onClickCapture = (event: React.MouseEvent) => {
		const state = clicks.current
		const {opened} = state
		const now = performance.now()
		if (event.target === event.currentTarget) state.fell = now
		if (event.detail > 1 && (now - state.changed < DOUBLE_CLICK_MS || now - state.fell < DOUBLE_CLICK_MS)) {
			event.preventDefault()
			event.stopPropagation()
			return
		}
		if (opened && performance.now() - opened.at < DOUBLE_CLICK_MS) {
			const same = Math.hypot(event.clientX - opened.x, event.clientY - opened.y) <= DOUBLE_CLICK_PX
			if (event.detail > 1 || event.detail === 0 || same) {
				event.preventDefault()
				event.stopPropagation()
				return
			}
		}
		state.last = {x: event.clientX, y: event.clientY, key: event.detail === 0}
	}
	const onKeyDownCapture = (event: React.KeyboardEvent) => {
		const state = clicks.current
		if (!event.repeat) state.held = false
		else if (state.held && (event.key === 'Enter' || event.key === ' ')) {
			event.preventDefault()
			event.stopPropagation()
		}
	}

	// The bar rides whichever listing has the stage (see barOffset): at rest
	// over one at its top, pinned over one that is scrolled. So when one level
	// gives way to another that is somewhere else, the bar is in another place
	// from one frame to the next. From the moment the stage changes hands the
	// bar is held where it was (a level still to come in has an empty listing,
	// which would send the bar to its rest and back), and as the level comes in
	// it goes to where that one has it.
	const bar = () =>
		boxRef.current?.closest('.umbrel-photos-column')?.querySelector<HTMLElement>(':scope > nav.umbrel-photos-actions')
	// Where the bar's ride has it, below its pin, as it is drawn now
	const barDrawn = (navigation: HTMLElement) => new DOMMatrixReadOnly(getComputedStyle(navigation).transform).m42
	// … and where it has it over the level that has the stage: by that level's
	// scroll, once its listing is the one the bar rides and has somewhere to
	// scroll. Until then (still being made, since the stage can change hands
	// before it has been drawn; not yet out from behind; nothing to scroll yet)
	// the ride has no listing to follow, and is read off the bar as drawn.
	const barRidden = (navigation: HTMLElement) => {
		const box = boxes.get(run.current.front)
		const scroller = box?.querySelector('.umbrel-photos-scroller')
		if (!scroller || box?.dataset.photosOffstage !== undefined || scroller.scrollHeight <= scroller.clientHeight)
			return barDrawn(navigation)
		return barOffset(scroller, latest.current.drop)
	}
	// How far the bar is moved from where its ride has it, to stand `keep` below its pin
	const barHeldBy = (navigation: HTMLElement, keep: number) => {
		const by = keep - barRidden(navigation)
		return Math.abs(by) < 0.5 ? 0 : by
	}
	// Where the bar is now, below its pin: its ride, and how far a level's
	// coming in still under way has it from there
	const barNow = () => {
		const navigation = bar()
		if (!navigation) return 0
		return barDrawn(navigation) + (Number.parseFloat(getComputedStyle(navigation).translate.split(' ')[1] ?? '0') || 0)
	}
	// The stage has changed hands: the bar stays where it was, `keep` below its pin
	const holdBar = (keep: number) => {
		const state = run.current
		const navigation = bar()
		window.cancelAnimationFrame(state.ride)
		if (!navigation) return
		state.barKeep = keep
		for (const animation of navigation.getAnimations()) if (animation.id === 'photos-level') animation.cancel()
		// (Against whichever level now has the stage: the one that was to come
		// in may itself give way before it does)
		const hold = () => {
			const by = barHeldBy(navigation, keep)
			navigation.style.translate = by === 0 ? '' : `0 ${by}px`
		}
		hold()
		// … while the level that is to come in is still finding its place
		const tick = () => {
			if (state.phase !== 'hold') return
			hold()
			state.ride = window.requestAnimationFrame(tick)
		}
		state.ride = window.requestAnimationFrame(tick)
	}
	// … and goes to where the level coming in has it
	const releaseBar = () => {
		const state = run.current
		const navigation = bar()
		window.cancelAnimationFrame(state.ride)
		if (!navigation) return
		// (Where the level coming in has it now: it may have found its place
		// since the bar was last held against it)
		const by = state.barKeep === null ? 0 : barHeldBy(navigation, state.barKeep)
		state.barKeep = null
		navigation.style.translate = ''
		if (by === 0 || latest.current.reduceMotion) return
		navigation.animate([{translate: `0 ${by}px`}, {translate: '0 0'}], {
			duration: IN_MS,
			easing: EASE,
			id: 'photos-level',
		})
	}
	// The point a level zooms about, in its own px: where a card was pressed
	// or landed on, else the middle of the top third of what the eye can see
	const originAt = (box: HTMLElement, point: {x: number; y: number} | null | undefined) => {
		const bounds = box.getBoundingClientRect()
		const {inset} = latest.current.frame
		return point
			? `${point.x - bounds.left}px ${point.y - bounds.top}px`
			: `50% ${inset + (bounds.height - inset) / 3}px`
	}

	// The level that has the stage comes in, once it has said it is on screen
	// where it was to open (and its photographs, if they are a moment away)
	const enter = useCallback((waited = false) => {
		const state = run.current
		const id = state.front
		const box = boxes.get(id)
		const ready = state.ready.get(id)
		const move = state.move
		if (state.phase !== 'hold' || !box || !ready || !move) return
		if (!waited && state.frontLevel !== 'days') {
			const pending = photosPending(box)
			if (pending.length > 0) {
				const again = () => state.front === id && enter(true)
				const timer = window.setTimeout(again, PHOTOS_WAIT_MS)
				void Promise.all(pending).then(() => {
					window.clearTimeout(timer)
					// (A frame on: a photograph that has loaded is drawn the frame after)
					requestAnimationFrame(again)
				})
				return
			}
		}
		state.phase = 'in'
		state.move = null
		const reduced = latest.current.reduceMotion
		for (const animation of box.getAnimations()) animation.cancel()
		box.style.opacity = ''
		box.style.pointerEvents = ''
		box.style.transformOrigin = originAt(box, ready.origin ?? move.origin)
		const from = reduced ? 1 : move.deeper ? FAR : NEAR
		const arriving = box.animate(
			[
				{opacity: 0, transform: `scale(${from})`},
				{opacity: 1, transform: 'scale(1)'},
			],
			{duration: reduced ? REDUCED_IN_MS : IN_MS, easing: EASE},
		)
		releaseBar()
		arriving.finished.then(
			() => {
				if (run.current.phase !== 'in' || run.current.front !== id) return
				run.current.phase = 'rest'
				box.style.transformOrigin = ''
				if (boxRef.current) boxRef.current.style.overflow = ''
			},
			() => undefined,
		)
	}, [])

	// The level being left gives the stage to the one arriving: gone already,
	// or (`under`) still to fade out beneath it as it comes in
	const handOver = useCallback(
		(under: Shown | null = null) => {
			const state = run.current
			const arriving = state.next
			if (!arriving) return
			window.cancelAnimationFrame(state.premount)
			window.clearTimeout(state.due)
			state.next = null
			state.phase = 'hold'
			const leavingId = state.front
			const leaving = boxes.get(leavingId)
			// (Where the bar is, read while the level leaving is still the one it rides)
			const keep = barNow()
			// (The bar rides the level that has the stage: one scroller at a time)
			if (leaving) leaving.dataset.photosOffstage = ''
			state.front = arriving.id
			state.frontLevel = arriving.level
			state.shown = arriving
			const box = boxes.get(arriving.id)
			if (box) delete box.dataset.photosOffstage
			setStage((current) => ({
				shown: arriving,
				next: null,
				leaving: under ? [...current.leaving, under] : current.leaving,
			}))
			entries.current.shown = entries.current.now
			holdBar(keep)
			// (Its photographs have been waited for once already, if they were)
			enter(state.photos?.id === arriving.id)
		},
		[enter],
	)

	// The level on screen goes, once the level arriving behind it is ready to
	// come in: laid out where it opens, and (cards) with the photographs of its
	// first screen, if they are a moment away. The two then change places in
	// one move. Or it goes alone, once that has been waited for long enough.
	const leave = useCallback(() => {
		const state = run.current
		if (state.phase !== 'out' || state.going) return
		const next = state.next
		const box = boxes.get(state.front)
		if (next && box && !state.overdue) {
			if (!state.ready.has(next.id)) return
			if (next.level !== 'days' && state.photos?.id !== next.id) {
				const behind = boxes.get(next.id)
				const pending = behind ? photosPending(behind) : []
				const photos = {id: next.id, done: pending.length === 0}
				state.photos = photos
				if (!photos.done) {
					const came = () => {
						if (photos.done) return
						photos.done = true
						leave()
					}
					const timer = window.setTimeout(came, PHOTOS_WAIT_MS)
					void Promise.all(pending).then(() => {
						window.clearTimeout(timer)
						// (A frame on: a photograph that has loaded is drawn the frame after)
						requestAnimationFrame(came)
					})
				}
			}
			if (state.photos?.id === next.id && !state.photos.done) return
		}
		state.going = true
		window.clearTimeout(state.due)
		if (!box) return handOver()
		// It fades from the opacity it has (one that was itself still arriving
		// has not all of it yet), and goes on moving as it was
		const opacity = getComputedStyle(box).opacity
		for (const animation of box.getAnimations()) if (animation.id === FADE) animation.cancel()
		const out = box.animate([{opacity}, {opacity: 0}], {
			duration: state.out,
			easing: latest.current.reduceMotion ? 'linear' : EASE_AWAY,
			fill: 'forwards',
			id: FADE,
		})
		// The level arriving is there to come in over it: the two go together
		const together = next !== null && !state.overdue && boxes.has(next.id)
		if (!together) {
			out.finished.then(
				() => handOver(),
				() => undefined,
			)
			return
		}
		const leaving = state.shown
		if (leaving.level === 'days') state.gridsLeaving += 1
		out.finished.then(
			() => {
				setStage((current) => ({...current, leaving: current.leaving.filter((left) => left !== leaving)}))
				if (leaving.level !== 'days') return
				state.gridsLeaving -= 1
				const waiting = state.afterGrid
				if (state.gridsLeaving > 0 || !waiting) return
				state.afterGrid = null
				waiting()
			},
			() => undefined,
		)
		handOver(leaving)
	}, [boxes, handOver])

	// The level changed (or, within a level, the address named another time)
	useLayoutEffect(() => {
		const state = run.current
		const from = state.next ?? state.shown
		if (level === from.level && (atKey === undefined || atKey === from.at)) return
		const deeper = levelDepth(level) > levelDepth(from.level)
		// A grid being left is remembered under its history entry, so that Back
		// or Forward to it finds it where it was (the cards say where they are
		// as they scroll: see useCardWindow)
		const leftAt = state.shown.level === 'days' && state.phase !== 'hold' && !state.next ? travel.focus?.() : undefined
		if (leftAt) travel.grids.set(entries.current.shown, leftAt)
		const origin = travel.origin
		travel.origin = null
		clicks.current.changed = performance.now()
		if (origin) {
			const {last} = clicks.current
			clicks.current.opened = {at: performance.now(), x: last.x, y: last.y}
			clicks.current.held = last.key
		}
		// The keyboard's focus stays with the cards: one that was in them goes
		// to the card the next level lands on, and comes back to the cards from
		// the grid, where it was left with nothing to be on
		const active = document.activeElement
		const inside = boxRef.current?.contains(active) ?? false
		if (inside) state.focused = true
		else if (active !== document.body) state.focused = false
		state.id += 1
		const arriving = arrive(
			state.id,
			inside || (active === document.body && state.focused),
			deeper ? undefined : from.arrival.month,
		)
		state.move = {deeper, origin, through: origin !== null && deeper}
		// Made behind the level that is going, a frame on, so that its going is
		// already under way. Not a grid behind a grid: the two would share one
		// list, and one's jump down it would be the other's too.
		const together = !(state.shown.level === 'days' && arriving.level === 'days')
		const premount = () => {
			window.cancelAnimationFrame(state.premount)
			if (!together) return
			state.premount = window.requestAnimationFrame(() => {
				if (state.next !== arriving || state.phase !== 'out') return
				// (Nor a grid while one is still fading out, for the same reason:
				// Days left and come straight back to. It is made once that one
				// has gone, a moment on.)
				if (arriving.level === 'days' && state.gridsLeaving > 0) {
					state.afterGrid = premount
					return
				}
				setStage((current) => ({...current, next: arriving}))
			})
		}
		if (state.phase === 'hold') {
			// Nothing is on screen: the level that was to come in gives way at once
			state.front = arriving.id
			state.frontLevel = arriving.level
			state.shown = arriving
			setStage((current) => ({shown: arriving, next: null, leaving: current.leaving}))
			entries.current.shown = entries.current.now
			return
		}
		state.next = arriving
		if (state.phase === 'out') return premount()
		const box = boxes.get(state.front)
		if (!box) return handOver()
		// It begins to move, and stays whole until the level arriving is ready
		// (see `leave`), out of the pointer's reach: what is pressed now is
		// pressed on the next. From wherever it is: one that was itself still
		// arriving goes on from the size it has reached, about the point it was
		// arriving about (moved under it, it would be seen to jump), and comes
		// to its full opacity meanwhile.
		const style = getComputedStyle(box)
		const opacity = style.opacity
		const transform = style.transform === 'none' ? 'scale(1)' : style.transform
		const arrivingStill = box.getAnimations().length > 0
		for (const animation of box.getAnimations()) animation.cancel()
		state.phase = 'out'
		box.style.pointerEvents = 'none'
		if (boxRef.current) boxRef.current.style.overflow = 'clip'
		const reduced = latest.current.reduceMotion
		state.to = reduced ? 1 : deeper ? (state.move.through ? THROUGH : NEAR) : FAR
		state.out = reduced ? REDUCED_OUT_MS : state.move.through ? THROUGH_OUT_MS : OUT_MS
		if (!arrivingStill) box.style.transformOrigin = originAt(box, origin)
		box.animate([{transform}, {transform: `scale(${state.to})`}], {
			duration: state.out + (reduced ? 0 : LEAD_MS),
			easing: EASE_MOVE,
			fill: 'forwards',
		})
		if (Number(opacity) < 1) {
			box.animate([{opacity}, {opacity: 1}], {duration: 120, easing: 'ease-out', fill: 'forwards', id: FADE})
		}
		state.going = false
		// (A grid behind a grid is not made until this one has gone: there is
		// nothing to wait for)
		state.overdue = !together
		window.clearTimeout(state.due)
		if (together) {
			state.due = window.setTimeout(() => {
				state.overdue = true
				leave()
			}, HELD_FOR_MS)
		} else leave()
		premount()
		// (Only the level and where it opens: `stage` is this effect's own doing)
	}, [level, atKey])
	useEffect(() => {
		const state = run.current
		const navigation = bar()
		return () => {
			window.cancelAnimationFrame(state.premount)
			window.clearTimeout(state.due)
			window.cancelAnimationFrame(state.ride)
			if (navigation) navigation.style.translate = ''
		}
	}, [])

	// A level says it is on screen where it was to open
	const onReady = useCallback(
		(id: number, ready: Ready) => {
			const state = run.current
			if (state.ready.has(id)) return
			state.ready.set(id, ready)
			setReadyId((newest) => Math.max(newest, id))
			if (state.front === id) enter()
			// (The level being left was waiting for this one)
			else if (state.next?.id === id) leave()
		},
		[enter, leave],
	)

	// A level that has the stage and has not said it is ready for a while: a
	// grid waiting on a slow link
	const waitingOn = readyId >= shown.id ? undefined : shown.id
	const [slow, setSlow] = useState<number>()
	useEffect(() => {
		if (waitingOn === undefined) return
		const timer = window.setTimeout(() => setSlow(waitingOn), SPINNER_AFTER_MS)
		return () => window.clearTimeout(timer)
	}, [waitingOn])

	const gridReady = useCallback(
		(id: number, toGrid: boolean) => {
			onReady(id, {})
			// The keyboard's focus was on the card that was opened: it goes on to the
			// first photo of what the card opened, the first tile clear of the bar
			// (a mosaic has no tiles to be on, and the focus is left where it fell)
			if (!toGrid) return
			const scroller = boxes.get(id)?.querySelector<HTMLElement>('.umbrel-photos-scroller')
			if (!scroller) return
			const bounds = scroller.getBoundingClientRect()
			const rtl = getComputedStyle(scroller).direction === 'rtl'
			const line = bounds.top + latest.current.frame.fadeFrom
			let first: {tile: HTMLElement; top: number; along: number} | undefined
			for (const tile of scroller.querySelectorAll<HTMLElement>('button[data-item-id]')) {
				const {top, left, right} = tile.getBoundingClientRect()
				const along = rtl ? -right : left
				if (top < line || (first && (top > first.top + 1 || (top > first.top - 1 && along >= first.along)))) continue
				first = {tile, top, along}
			}
			first?.tile.focus({preventScroll: true})
		},
		[onReady, boxes],
	)
	// (A library the calendar knows nothing of yet, though the list has its
	// photos, is shown as what there is to show: the grid)
	const asCards = (view: Shown) => view.level !== 'days' && calendar?.years.length !== 0
	const waitingForCalendar = asCards(shown) && !calendar
	return (
		<div
			ref={boxRef}
			className='relative h-full w-full'
			onClickCapture={onClickCapture}
			onKeyDownCapture={onKeyDownCapture}
		>
			<SelectionEndsWithDays level={level} />
			{[...stage.leaving, shown, stage.next].map((view) => {
				if (!view) return null
				const cards = asCards(view)
				const {id} = view
				return (
					<div key={id} ref={boxRefFor(id)} className='absolute inset-0'>
						<PhotosViewScope {...scopeFor(id)}>
							<CoversArriveBy value={view.warmUntil}>
								{cards && !calendar ? null : cards && view.level === 'years' ? (
									<YearsView
										frame={frame}
										calendar={calendar!}
										arrive={view.arrival}
										onReady={(ready) => onReady(id, ready ?? {})}
										onPrefetch={prefetch}
									/>
								) : cards && view.level === 'months' ? (
									<MonthsView
										frame={frame}
										calendar={calendar!}
										arrive={view.arrival}
										onReady={(ready) => onReady(id, ready ?? {})}
										onPrefetch={prefetch}
									/>
								) : (
									grid({
										key: `days:${id}`,
										arriveAt:
											view.arrival.month === undefined
												? undefined
												: {month: view.arrival.month, fraction: view.arrival.fraction, exact: view.arrival.exact},
										arriveBy: view.warmUntil,
										onReady: () => gridReady(id, view.arrival.focus === true),
									})
								)}
							</CoversArriveBy>
						</PhotosViewScope>
					</div>
				)
			})}
			{waitingForCalendar ? (
				// The calendar is still being read: as a listing waits for its first page
				<div className='absolute inset-0 isolate flex items-center justify-center' style={{paddingTop: frame.inset}}>
					<GhostGrid />
					<TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />
				</div>
			) : (
				slow !== undefined &&
				slow === waitingOn && (
					<div
						className='pointer-events-none absolute inset-0 flex items-center justify-center motion-safe:animate-in motion-safe:duration-200 motion-safe:fade-in'
						style={{paddingTop: frame.inset}}
					>
						<TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />
					</div>
				)
			)}
		</div>
	)
}

// The photographs on a level's first screen that have been asked for and have
// not come: each as a promise that settles when it has (or cannot)
function photosPending(box: HTMLElement) {
	const bounds = box.getBoundingClientRect()
	const pending: Promise<unknown>[] = []
	for (const image of box.querySelectorAll('img')) {
		if (image.complete || !image.getAttribute('src')) continue
		const {top, bottom} = image.getBoundingClientRect()
		if (bottom <= bounds.top || top >= bounds.bottom) continue
		pending.push(
			new Promise((resolve) => {
				image.addEventListener('load', resolve, {once: true})
				image.addEventListener('error', resolve, {once: true})
			}),
		)
	}
	return pending
}

// What is selected is selected in the grid, and nothing on a year's or a
// month's card can be: a selection that came along to the cards (Back from
// the photos a card had opened changes the level, not the page) would leave
// the bar offering to delete photos that are not on screen. It ends there.
// Not one being gathered for an album, or a cover being chosen: those follow
// the user through every view on purpose. (Its own component, so that the
// stage does not draw again each time a photo is selected.)
function SelectionEndsWithDays({level}: {level: Level}) {
	const {selecting, pickingFor, coveringFor, done} = usePhotosSelection()
	const stray = level !== 'days' && selecting && !pickingFor && !coveringFor
	useEffect(() => {
		if (stray) done()
	}, [stray, done])
	return null
}
