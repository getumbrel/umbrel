// The motion of a window coming over Home and going away again.
//
// A window's presentation is one number, p: 0 with Home in front, 1 with the
// window fully up. p follows a critically damped spring, worked out here in
// closed form, so its position and velocity are known at any moment without
// asking the page. Every element that moves with it (the window's surface and
// Home) gets that spring baked into WAAPI keyframes of `transform` and
// `opacity` and nothing else, so the compositor plays it: a route mounting on
// the main thread can't hold it up, and every engine sees the same spring,
// Safari versions without `linear()` easing included.
//
// A new target (open during a close, close during an open) reads p and its
// velocity from the spring, cancels what is running and bakes a new spring
// from there, for every element in the same task and with the same start time.
// So an interruption carries on from where the window is, at the speed it was
// going, and Home and the window can't drift apart.
//
// Nothing here knows about the router. The window manager calls open and close
// as the URL changes (see router-sync.ts).

import {setLensesPaused} from '@/lib/glass-webgl'

import {useWindowStore, type WindowPhase} from './store'

/** Where p is and how fast it's moving, in p per second */
export type Progress = {p: number; v: number}

export type PresentationResult = 'finished' | 'interrupted'

// Spring stiffness as an angular frequency (rad/s, mass 1). Critically damped,
// so it never overshoots. Opening settles visually in about 0.32 s; closing is
// quicker, which is how a dismissal should feel.
const OPEN_OMEGA = 22
const CLOSE_OMEGA = 32
// Close enough to the target to stop: a twentieth of a pixel of the 24 px rise
const SETTLE_DISTANCE = 0.002
// One baked keyframe per frame at 60 Hz, interpolated linearly in between
const KEYFRAME_STEP_MS = 1000 / 60

// Reduced motion keeps the same model with a straight, short cross-fade
const REDUCED_DURATION_MS = 150

// The arriving window's rise: from a little below and a little smaller, out of
// the point that was tapped
const SURFACE_RISE_PX = 24
const SURFACE_START_SCALE = 0.955
// Home steps back as the window comes forward
const HOME_END_SCALE = 0.97
// The window is fully opaque by p = 0.4 and Home is gone only at p = 0.6. The
// two together never add up to less than full: no frame shows neither.
const SURFACE_OPAQUE_AT = 0.4
// Where an open from rest starts: the window at this opacity in its first frame
const OPEN_FIRST_OPACITY = 0.15
const HOME_GONE_AT = 0.6

// Switching windows: the old content goes quickly, the new one comes in a beat
// later and more slowly, so their text never sits on top of each other at half strength
const CROSSFADE_OUT_MS = 90
const CROSSFADE_IN_MS = 180
const CROSSFADE_IN_DELAY_MS = 60
export const CROSSFADE_READY_TIMEOUT_MS = 150
const REDUCED_CROSSFADE_MS = 120

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

/** A critically damped spring from (p0, v0) towards `target`, `t` seconds in */
export function springAt(p0: number, v0: number, target: number, omega: number, t: number): Progress {
	const c1 = p0 - target
	const c2 = v0 + omega * c1
	const decay = Math.exp(-omega * t)
	return {
		p: target + (c1 + c2 * t) * decay,
		v: (c2 - omega * (c1 + c2 * t)) * decay,
	}
}

/** How long, in seconds, the spring takes to come to rest at its target */
export function springSettleTime(p0: number, v0: number, target: number, omega: number) {
	if (Math.abs(p0 - target) < SETTLE_DISTANCE && Math.abs(v0) < SETTLE_DISTANCE * omega) return 0
	// The envelope only shrinks once past its peak, so step until both the
	// distance and the speed are negligible
	for (let ms = 1; ms <= 3000; ms++) {
		const {p, v} = springAt(p0, v0, target, omega, ms / 1000)
		if (Math.abs(p - target) < SETTLE_DISTANCE && Math.abs(v) < SETTLE_DISTANCE * omega) return ms / 1000
	}
	return 3
}

/** p over time, sampled once per frame from `from` to the end */
export function sampleSpring(from: Progress, target: number, omega: number) {
	const duration = springSettleTime(from.p, from.v, target, omega)
	const steps = Math.max(1, Math.ceil((duration * 1000) / KEYFRAME_STEP_MS))
	const samples: number[] = []
	for (let i = 0; i <= steps; i++) samples.push(springAt(from.p, from.v, target, omega, (duration * i) / steps).p)
	// Land exactly on the target, so what is left on screen is the resting state
	samples[steps] = target
	return {samples, durationMs: duration * 1000}
}

type Motion = {
	from: Progress
	target: 0 | 1
	/** document.timeline time the motion started at, null until it has */
	startTime: number | null
	reduced: boolean
	omega: number
	durationMs: number
	animations: Animation[]
	resolve: (result: PresentationResult) => void
	promise: Promise<PresentationResult>
}

/** What each moving element shows at a given p */
export type PresentationStyle = {
	surface: (p: number, reduced: boolean) => {transform: string; opacity: number}
	home: (p: number, reduced: boolean) => {transform: string; opacity: number}
	/** Anything else that arrives with the window (the edit-widgets row) */
	accessory?: (p: number, reduced: boolean) => {transform: string; opacity: number}
}

/** The sheet: the window rises and grows from the tapped point while Home steps back */
export const sheetStyle: PresentationStyle = {
	surface(p, reduced) {
		const q = clamp01(p)
		if (reduced) return {transform: 'none', opacity: q}
		return {
			transform: `translateY(${(SURFACE_RISE_PX * (1 - q)).toFixed(3)}px) scale(${(SURFACE_START_SCALE + (1 - SURFACE_START_SCALE) * q).toFixed(5)})`,
			opacity: clamp01(q / SURFACE_OPAQUE_AT),
		}
	},
	home(p, reduced) {
		const q = clamp01(p)
		if (reduced) return {transform: 'none', opacity: 1 - q}
		return {
			transform: `scale(${(1 - (1 - HOME_END_SCALE) * q).toFixed(5)})`,
			opacity: 1 - clamp01(q / HOME_GONE_AT),
		}
	},
}

const isWebKit = typeof navigator !== 'undefined' && navigator.vendor === 'Apple Computer, Inc.'
const reducedMotionQuery =
	typeof window !== 'undefined' && window.matchMedia ? window.matchMedia('(prefers-reduced-motion: reduce)') : null

function now() {
	const time = document.timeline.currentTime
	return typeof time === 'number' ? time : performance.now()
}

export type Presentation = ReturnType<typeof createPresentation>

/**
 * One window's presentation. The sheet windows share the default one below;
 * the widget editor has its own, with its own look, over the same Home.
 */
export function createPresentation(style: PresentationStyle, options: {writesPhase?: boolean} = {}) {
	let surface: HTMLElement | null = null
	let lastSurface: HTMLElement | null = null
	let accessory: HTMLElement | null = null
	let lastAccessory: HTMLElement | null = null
	let origin: string | null = null
	let rest: Progress = {p: 0, v: 0}
	let motion: Motion | null = null

	function setPhase(phase: WindowPhase) {
		if (options.writesPhase) useWindowStore.getState().setPhase(phase)
	}

	function progressAt(time: number): Progress {
		if (!motion) return rest
		if (motion.startTime === null) return motion.from
		const elapsed = Math.max(0, time - motion.startTime)
		if (motion.reduced) {
			const t = motion.durationMs === 0 ? 1 : Math.min(1, elapsed / motion.durationMs)
			return {p: motion.from.p + (motion.target - motion.from.p) * t, v: 0}
		}
		if (elapsed >= motion.durationMs) return {p: motion.target, v: 0}
		return springAt(motion.from.p, motion.from.v, motion.target, motion.omega, elapsed / 1000)
	}

	// Elements at rest show their resting state through inline styles: no
	// animation left filling, and nothing drawn that can't be seen. Never through
	// `visibility`: it is inherited, so turning it back on restyles every element
	// inside, in the very frame a window starts to move (about 5 ms for Home,
	// measured). A closed surface is skipped with `content-visibility: hidden`,
	// cheap to lift since what it holds by then is little more than its chrome.
	// A covered Home is only made transparent: the compositor draws nothing at
	// opacity 0, and lifting a skip there would restyle the ~450 elements whose
	// styles went stale while skipped (5.7 ms, measured), in a close's first frame.
	function applyRest(p: 0 | 1) {
		const reduced = !!reducedMotionQuery?.matches
		if (surface) {
			const s = style.surface(p, reduced)
			surface.style.transform = p === 1 ? '' : s.transform
			surface.style.opacity = p === 1 ? '' : String(s.opacity)
			surface.style.contentVisibility = p === 0 ? 'hidden' : ''
		}
		if (accessory && style.accessory) {
			const a = style.accessory(p, reduced)
			accessory.style.transform = p === 1 ? '' : a.transform
			accessory.style.opacity = p === 1 ? '' : String(a.opacity)
		}
		const home = homeElement
		if (home && homeOwner === api && !homeCoveredByRoute) {
			const h = style.home(p, reduced)
			home.style.transform = p === 0 ? '' : h.transform
			home.style.opacity = p === 0 ? '' : String(h.opacity)
			// Covered, Home is transparent (so not drawn) and out of reach (Tab
			// would otherwise walk it). Reach changes only at rest, so it never lands
			// in a frame that starts a motion: until a close lands Home stays out of
			// reach, and until an open lands it is still within it.
			home.inert = p === 1
			setLensesPaused(p === 1 ? home : null)
		}
	}

	function cancelAnimations() {
		if (!motion) return
		for (const animation of motion.animations) animation.cancel()
		motion.animations = []
	}

	function animateElement(
		element: HTMLElement,
		map: (p: number, reduced: boolean) => {transform: string; opacity: number},
		samples: number[],
		durationMs: number,
		reduced: boolean,
	) {
		const keyframes = samples.map((p) => {
			const {transform, opacity} = map(p, reduced)
			return {transform, opacity}
		})
		// Inline values under the animation are the resting ones it lands on, so
		// a cancelled or finished animation never shows a frame of something else
		const last = keyframes[keyframes.length - 1]
		element.style.transform = last.transform
		element.style.opacity = String(last.opacity)
		return element.animate(keyframes, {duration: Math.max(1, durationMs), easing: 'linear', fill: 'both'})
	}

	function start(target: 0 | 1, withHome = true): Promise<PresentationResult> {
		const time = now()
		let from = progressAt(time)
		const reduced = !!reducedMotionQuery?.matches

		// Already on its way there: the same open asked again
		if (motion && motion.target === target) return motion.promise
		if (!motion && from.p === target && from.v === 0) {
			setPhase(target === 1 ? 'presented' : 'hidden')
			return Promise.resolve('finished')
		}

		// An open from rest starts a step in, where the window is already faintly
		// there (opacity 0.15): the first frame after the press shows something,
		// rather than a frame of the spring's invisible first few pixels
		if (target === 1 && !motion && from.p === 0 && from.v === 0) {
			from = {p: reduced ? OPEN_FIRST_OPACITY : OPEN_FIRST_OPACITY * SURFACE_OPAQUE_AT, v: 0}
		}

		const previous = motion
		cancelAnimations()

		let samples: number[]
		let durationMs: number
		const omega = target === 1 ? OPEN_OMEGA : CLOSE_OMEGA
		if (reduced) {
			durationMs = REDUCED_DURATION_MS * Math.abs(target - from.p)
			samples = [from.p, target]
		} else {
			;({samples, durationMs} = sampleSpring(from, target, omega))
		}

		let resolve!: (result: PresentationResult) => void
		const promise = new Promise<PresentationResult>((r) => (resolve = r))
		const next: Motion = {from, target, startTime: null, reduced, omega, durationMs, animations: [], resolve, promise}
		motion = next
		previous?.resolve('interrupted')

		// Take Home over from whichever presentation last moved it (the widget
		// editor handing over to a window, say), so only one of them ever writes
		// Home and the other's cleanup leaves it alone. If that one has Home more
		// covered than this one starts at, Home holds there until this one passes
		// it, rather than flashing back in at this one's starting point.
		const home = withHome ? homeElement : null
		// A full-screen route over Home (Machines) keeps it covered throughout
		let homeFloor = homeCoveredByRoute ? 1 : 0
		if (home && homeOwner && homeOwner !== api) {
			const other = homeOwner.getProgress().p
			homeOwner.releaseHome()
			if (other > from.p) homeFloor = Math.max(homeFloor, other)
		}
		if (home) {
			homeOwner = api
			// Home is on the move: its lenses hold still until it's back at rest in front
			setLensesPaused(home)
		}

		if (surface) {
			// Animating transform and opacity promotes it for as long as it moves; a
			// will-change set and cleared around each motion would only restyle it
			surface.style.contentVisibility = ''
			if (origin && target === 1) surface.style.transformOrigin = origin
			next.animations.push(animateElement(surface, style.surface, samples, durationMs, reduced))
		}
		if (accessory && style.accessory) {
			next.animations.push(animateElement(accessory, style.accessory, samples, durationMs, reduced))
		}
		if (home) {
			const homeSamples = homeFloor > 0 ? samples.map((p) => Math.max(p, homeFloor)) : samples
			next.animations.push(animateElement(home, style.home, homeSamples, durationMs, reduced))
		}

		setPhase(target === 1 ? 'presenting' : 'dismissing')

		// Lands once every animation of this motion has ended, finished or
		// cancelled: another presentation taking Home over cancels this one's Home
		// animation, and the surface's own motion must still land. A newer motion of
		// this presentation has resolved this one already ('interrupted').
		const settle = () => {
			void Promise.allSettled(next.animations.map((animation) => animation.finished)).then(() => {
				if (motion !== next) return
				motion = null
				rest = {p: target, v: 0}
				cancelAnimationsOf(next)
				applyRest(target)
				setPhase(target === 1 ? 'presented' : 'hidden')
				next.resolve('finished')
			})
		}

		if (next.animations.length === 0) {
			next.startTime = now()
			settle()
		} else if (isWebKit) {
			// Safari starts an animation's clock when it resolves style, before it
			// draws the frame the animation is in, so the work that follows a click
			// (the window's content rendering) would eat the start. They are started
			// here, in the click, and pinned to the first frame actually drawn: the
			// next animation frame callback runs inside that frame's rendering, so a
			// start time set there is where the motion visibly begins.
			requestAnimationFrame(() => {
				if (motion !== next) return
				const startTime = now()
				next.startTime = startTime
				for (const animation of next.animations) animation.startTime = startTime
			})
			settle()
		} else {
			// Chrome gives animations started in one task the same start time, taken
			// when the frame that carries them is committed: never in the past, so a
			// long render after the click delays the start instead of skipping the
			// first part of it. The spring's clock is read from that start time.
			const [first] = next.animations
			void first.ready.then(
				() => {
					if (motion !== next) return
					const startTime = typeof first.startTime === 'number' ? first.startTime : now()
					next.startTime = startTime
					// They share it already; this only makes sure
					for (const animation of next.animations) {
						if (animation.startTime !== startTime) animation.startTime = startTime
					}
				},
				// A motion interrupted before its first frame is cancelled, which
				// rejects `ready`; the motion that replaced it has its own start
				() => {},
			)
			settle()
		}

		return promise
	}

	function cancelAnimationsOf(done: Motion) {
		for (const animation of done.animations) animation.cancel()
		done.animations = []
	}

	const api = {
		/** The window's surface: the element that rises and sinks */
		registerSurface(element: HTMLElement | null) {
			// Ref callbacks can detach and reattach the same element on a re-render:
			// that one keeps the origin and styles it already has. Let go of, it is
			// forgotten, so nothing here keeps an unmounted window alive.
			const isNew = element !== null && element !== lastSurface
			surface = element
			if (!element) lastSurface = null
			if (!element || !isNew) return
			lastSurface = element
			element.style.transformOrigin = origin ?? '50% 100%'
			if (!motion) applyRest(rest.p === 1 ? 1 : 0)
		},
		registerAccessory(element: HTMLElement | null) {
			const isNew = element !== null && element !== lastAccessory
			accessory = element
			if (!element) lastAccessory = null
			if (!element || !isNew) return
			lastAccessory = element
			if (!motion) applyRest(rest.p === 1 ? 1 : 0)
		},
		/** Bring the window up from wherever it is. `source` is where it was asked for */
		open({source}: {source?: DOMRect | null} = {}): Promise<PresentationResult> {
			if (!motion || motion.target !== 1) origin = originFor(source ?? null)
			return start(1)
		},
		/** Take the window away from wherever it is */
		close({home = true}: {home?: boolean} = {}): Promise<PresentationResult> {
			// `home: false` for a surface leaving while something else has Home
			return start(0, home)
		},
		/** The surface and accessory registered now */
		elements() {
			return {surface, accessory}
		},
		/**
		 * Straight to the end, with no motion: a deep link that loads with a window
		 * up, or a back swipe that Safari has already animated
		 */
		jumpTo(p: 0 | 1) {
			const previous = motion
			cancelAnimations()
			motion = null
			rest = {p, v: 0}
			if (homeElement && homeOwner && homeOwner !== api) homeOwner.releaseHome()
			if (homeElement) homeOwner = api
			applyRest(p)
			setPhase(p === 1 ? 'presented' : 'hidden')
			previous?.resolve('interrupted')
		},
		/** p and its velocity right now, from the spring itself rather than the page */
		getProgress(): Progress {
			return progressAt(now())
		},
		/** Whether a motion towards fully up is running */
		isOpening() {
			return motion?.target === 1
		},
		/** Whether this presentation was the last to move Home */
		ownsHome() {
			return homeOwner === api
		},
		/** @internal Another presentation has taken Home over */
		releaseHome() {
			if (!motion || !homeElement) return
			const index = motion.animations.findIndex((animation) => {
				const effect = animation.effect
				return effect instanceof KeyframeEffect && effect.target === homeElement
			})
			if (index === -1) return
			motion.animations[index].cancel()
			motion.animations.splice(index, 1)
		},
	}

	// The surface grows out of the point that was tapped: its centre, in the
	// surface's own box. Without one, out of the bottom edge, where the dock is.
	function originFor(source: DOMRect | null) {
		if (!surface || !source) return '50% 100%'
		// Within the window: a point measured before a resize (or anything else
		// gone stale) must not sweep the window in from off screen
		const cx = Math.min(Math.max(source.left + source.width / 2, 0), window.innerWidth)
		const cy = Math.min(Math.max(source.top + source.height / 2, 0), window.innerHeight)
		const x = cx - surface.offsetLeft
		const y = cy - surface.offsetTop
		return `${Math.round(x)}px ${Math.round(y)}px`
	}

	return api
}

// Home is one element shared by every presentation that covers it
let homeElement: HTMLElement | null = null
let lastHomeElement: HTMLElement | null = null
let homeOwner: Presentation | null = null
// Covered by a full-screen route that isn't a window (Machines), see coverHome
let homeCoveredByRoute = false
let routeReveal: Animation | null = null

/** Home's content: the element that steps back as a window comes over it */
export function registerHome(element: HTMLElement | null) {
	const isNew = element !== null && element !== lastHomeElement
	homeElement = element
	// Let go of, Home is forgotten: an unmounted desktop (under a full-screen
	// cover, say) must not be kept alive from here, lens canvases and all
	if (!element) {
		lastHomeElement = null
		// Nor kept alive as the lenses' pause scope
		setLensesPaused(null)
	}
	if (!element || !isNew) return
	lastHomeElement = element
	element.style.transformOrigin = '50% 50%'
	// A window that is already up (a deep link) keeps Home covered from the start
	const owner = homeOwner ?? sheetPresentation
	const {p} = owner.getProgress()
	if (p >= 1 || homeCoveredByRoute) {
		element.style.opacity = '0'
		element.inert = true
		setLensesPaused(element)
	}
}

// How quickly Home comes back when a full-screen route over it leaves, as it did
// before windows had their own motion
const ROUTE_REVEAL_MS = 150

/**
 * Home covered by a full-screen route that isn't a window (Machines): hidden at
 * once and out of reach, as long as the route is up, whatever the windows do
 * meanwhile. Coming back to Home, it fades in, unless a window is up or on its
 * way, which then has Home.
 */
export function coverHome(covered: boolean) {
	if (covered === homeCoveredByRoute) return
	homeCoveredByRoute = covered
	const home = homeElement
	if (!home) return
	routeReveal?.cancel()
	routeReveal = null
	if (covered) {
		homeOwner?.releaseHome()
		home.style.opacity = '0'
		home.inert = true
		setLensesPaused(home)
		return
	}
	const owner = homeOwner ?? sheetPresentation
	if (owner.getProgress().p > 0 || owner.isOpening()) return
	home.style.transform = ''
	home.style.opacity = ''
	home.inert = false
	const reveal = home.animate([{opacity: 0}, {opacity: 1}], {duration: ROUTE_REVEAL_MS, easing: 'ease-out'})
	routeReveal = reveal
	void reveal.finished.then(
		() => {
			if (routeReveal === reveal && !homeCoveredByRoute) setLensesPaused(null)
		},
		() => {},
	)
}

/** The windows that share the sheet surface (Files, Photos, the App Stores, Settings) */
export const sheetPresentation = createPresentation(sheetStyle, {writesPhase: true})

export const registerSurface = sheetPresentation.registerSurface
export const open = sheetPresentation.open
export const close = sheetPresentation.close
export const jumpTo = sheetPresentation.jumpTo

// Content cross-fades, one per element, so a new one can start from where an
// unfinished one left off
const contentFades = new WeakMap<HTMLElement, Animation>()

function fadeContent(element: HTMLElement, to: 0 | 1, durationMs: number, delayMs: number, easing: string) {
	const running = contentFades.get(element)
	const from = running ? Number(getComputedStyle(element).opacity) : to === 1 ? 0 : 1
	running?.cancel()
	element.style.opacity = to === 1 ? '' : '0'
	const animation = element.animate([{opacity: from}, {opacity: to}], {
		duration: durationMs,
		delay: delayMs,
		easing,
		fill: 'both',
	})
	contentFades.set(element, animation)
	return animation.finished.then(
		() => {
			if (contentFades.get(element) !== animation) return
			contentFades.delete(element)
			animation.cancel()
		},
		() => {},
	)
}

// When the outgoing content started to leave, so the incoming one comes in a
// beat after it, however late it is asked for
let switchStartedAt = -Infinity

/**
 * The first half of a switch between windows, called in the click: the content
 * in front starts to fade out now, before the next window's content exists.
 * The surface itself stays still. A switch back mid-fade simply turns the fade
 * around from where it is (see `finishSwitch`). The element is left at opacity
 * 0 until `finishSwitch` or `revealContent` brings it back.
 */
export function beginSwitch(outElement: HTMLElement | null) {
	if (!outElement) return Promise.resolve()
	// Already faded out by an earlier call for this same switch (the router sync
	// starts it in the input's task; the host asks again once it renders, by
	// which time a fast fade has landed). Fading it again would start from 1 and
	// flash the old content back for a beat
	if (!contentFades.has(outElement) && outElement.style.opacity === '0') return Promise.resolve()
	switchStartedAt = now()
	const reduced = !!reducedMotionQuery?.matches
	return fadeContent(outElement, 0, reduced ? REDUCED_CROSSFADE_MS : CROSSFADE_OUT_MS, 0, 'cubic-bezier(0.4, 0, 1, 1)')
}

/**
 * The second half: `inElement` fades in once it's `ready` (or soon after, ready
 * or not: a real header is better than old content held too long), a beat after
 * the outgoing one began to leave. Content that was itself fading out (a switch
 * straight back) is held where it is and comes back from there, never from 0.
 */
export function finishSwitch(inElement: HTMLElement | null, {ready}: {ready?: Promise<void>} = {}): Promise<void> {
	if (!inElement) return Promise.resolve()
	const reduced = !!reducedMotionQuery?.matches
	// Hold it where it is: mid-fade if it was leaving, otherwise out of sight
	const running = contentFades.get(inElement)
	const current = running ? Number(getComputedStyle(inElement).opacity) : 0
	running?.cancel()
	const held = inElement.animate([{opacity: current}, {opacity: current}], {duration: 1, fill: 'forwards'})
	contentFades.set(inElement, held)
	const timeout = new Promise<void>((resolve) => setTimeout(resolve, CROSSFADE_READY_TIMEOUT_MS))
	const readyOrTimeout = ready ? Promise.race([ready.catch(() => {}), timeout]) : Promise.resolve()
	return readyOrTimeout.then(() => {
		if (contentFades.get(inElement) !== held) return
		const delay = reduced ? 0 : Math.max(0, switchStartedAt + CROSSFADE_IN_DELAY_MS - now())
		return fadeContent(
			inElement,
			1,
			reduced ? REDUCED_CROSSFADE_MS : CROSSFADE_IN_MS,
			delay,
			'cubic-bezier(0, 0, 0.2, 1)',
		)
	})
}

/** Show content as it is, cancelling any fade on it: a window coming back from Home with its content */
export function revealContent(element: HTMLElement | null) {
	if (!element) return
	contentFades.get(element)?.cancel()
	contentFades.delete(element)
	element.style.opacity = ''
}
