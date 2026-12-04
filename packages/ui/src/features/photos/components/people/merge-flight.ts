import {useSyncExternalStore} from 'react'

// A merge, shown: the faces of whoever is being folded in lift from where
// they are (their circle in the grid, the faces in a question about them)
// and arc across to the person they are becoming, each growing to that
// person's size as it comes. It lands on them exactly, and for a beat is
// their face; then the next lands and is, and the next. The last stays a
// moment longer and dissolves, and the person is themselves again with
// everyone who came now in them: a ring goes out, their count rolls up, and
// the grid closes ranks. A merge is rare, cannot be undone and was just
// confirmed: it is the one moment on this page that is an event, and seeing
// who went where is also how it is checked.
//
// Whoever starts a merge says so here (startMergeFlight) as they start it.
// The People grid is the stage: it holds its list as it was until the faces
// have landed, and runs the flight (flyFaces). With no grid on screen
// nothing is held and nothing flies.

export type MergeFlight = {into: string; ids: readonly string[]}
type Flying = MergeFlight & {land: () => void}

let flight: Flying | null = null
let stages = 0
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}
const land = () => {
	const landing = flight
	if (!landing) return
	flight = null
	landing.land()
	tell()
}

// The merge on its way across the screen, if one is
export const useMergeFlight = (): MergeFlight | null => useSyncExternalStore(subscribe, () => flight)

// A grid that will show flights, for as long as it is mounted
export function openMergeStage() {
	stages++
	return () => {
		stages--
		if (stages === 0) land()
	}
}

// Called in the same breath as the merge itself, before the lists change.
// Resolves when the faces have landed (at once where there is no grid to
// show them): what would move the page under them, like leaving selection,
// waits for that.
export function startMergeFlight(next: MergeFlight) {
	// One at a time: a second merge begun before the first has landed lands it
	land()
	if (stages === 0) return Promise.resolve()
	return new Promise<void>((resolve) => {
		flight = {...next, land: resolve}
		tell()
	})
}

export function endMergeFlight(done: MergeFlight) {
	if (flight === done) land()
}

// The merge did not happen: nobody went anywhere, so nobody is shown
// arriving. The faces in the air are taken down where they are.
const failed = new WeakSet<MergeFlight>()
export function failMergeFlight() {
	if (flight) failed.add(flight)
	land()
}
export const mergeFlightFailed = (flown: MergeFlight) => failed.has(flown)

// Marks in the page: every face of a person that can lift off, and the one
// circle of a person that faces fly to
export const flightSource = (personId: string) => ({'data-merge-source': personId})
export const flightTarget = (personId: string) => ({'data-merge-target': personId})

// Past this many, the rest go quietly: a dozen is a flock, forty is a blur
const MOST_FLYERS = 12
// The faces sit a beat before they go: what was just confirmed is still
// leaving the screen, and a lift-off under it would be missed
const LIFT_OFF_MS = 110
// Between one face lifting and the next
const LIFT_STEP_MS = 45
// Between one face landing and the next: long enough for each to be seen as
// the person's face before the next is. Many share SEATING_MS between them,
// and go by like a deck riffled.
const BEAT_MS = 140
const SEATING_MS = 520
// How far the person has leaned in by the time the first face lands, and is
// again at every landing after: the size a face comes to, to land on them exactly
const LEAN = 1.04
const SWELL = 1.075
// How long the last face is the person's before it gives way to their own,
// and how long that takes
const HELD_MS = 120
const DISSOLVE_MS = 300
// Faces move across the page: away promptly (the question after this one is
// coming up where they stood), and still travelling a little as they land,
// which the person takes up: a face that slowed to nothing first would hang
// in front of them among the ones behind it
const ACROSS = 'cubic-bezier(0.4, 0.1, 0.5, 0.92)'
// The swing of the arc: out to its widest and back
const OUT = 'cubic-bezier(0.33, 1, 0.68, 1)'
const BACK = 'cubic-bezier(0.4, 0, 0.6, 1)'
// A face coming to the person's size: most of it late, and gently home
const GROW = 'cubic-bezier(0.5, 0, 0.2, 1)'
// The person settling after taking them in, a touch past rest and back
const SETTLE = 'cubic-bezier(0.3, 1.45, 0.6, 1)'

const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value))

// When each of a flock lands, counted from the start, given how long each
// would take to fly on its own (nearest first): in the order they left, and
// never closer together than a beat. One that would be there early flies a
// little longer.
export function landingTimes(flights: readonly number[]) {
	const beat = flights.length > 1 ? Math.min(BEAT_MS, SEATING_MS / (flights.length - 1)) : 0
	const liftStep = Math.min(LIFT_STEP_MS, beat * 0.45)
	const landings: {delay: number; landing: number}[] = []
	flights.forEach((duration, index) => {
		const delay = LIFT_OFF_MS + index * liftStep
		const landing = Math.max(delay + duration, index > 0 ? landings[index - 1].landing + beat : 0)
		landings.push({delay, landing})
	})
	return {beat, landings}
}

// Runs the flight in `layer`, a box over the grid that does not scroll and
// clips what leaves it. `landed` is called once, as the last face gives way
// to the person's own: the moment the lists may change. Only transforms and
// opacity move, on copies of the faces, so nothing is laid out or painted
// again while they fly and the frames are the compositor's. Positions are
// read once, at the start.
export function flyFaces({
	layer,
	scroller,
	flight: {into, ids},
	landed,
}: {
	layer: HTMLElement
	scroller: HTMLElement | null
	flight: MergeFlight
	landed: () => void
}): () => void {
	const root = layer.parentElement ?? document
	const target = root.querySelector<HTMLElement>(`[data-merge-target="${CSS.escape(into)}"]`)
	const box = layer.getBoundingClientRect()
	const onScreen = (rect: DOMRect) =>
		rect.width > 0 && rect.bottom > box.top && rect.top < box.bottom && rect.right > box.left && rect.left < box.right
	const sources = ids
		.flatMap((id) => [...root.querySelectorAll<HTMLElement>(`[data-merge-source="${CSS.escape(id)}"]`)])
		.map((element) => ({element, rect: element.getBoundingClientRect()}))
		.filter(({rect}) => onScreen(rect))
	const to = target?.getBoundingClientRect()
	if (!target || !to || to.width === 0 || sources.length === 0) {
		landed()
		return () => {}
	}
	// What scrolls up under the bar dissolves there, and so does a face flying
	// past it. The layer does not scroll, so while faces are in it, it is
	// moved by however far the page has been scrolled since they set off:
	// they stay over the grid they left, and land on the person and not
	// where the person was.
	let followScroll = () => {}
	if (scroller) {
		const mask = getComputedStyle(scroller).maskImage
		layer.style.maskImage = mask
		layer.style.webkitMaskImage = mask
		const from = scroller.scrollTop
		followScroll = () => {
			layer.style.translate = `0 ${from - scroller.scrollTop}px`
		}
		scroller.addEventListener('scroll', followScroll, {passive: true})
	}
	const flyers = new Set<HTMLElement>()
	const down = (flyer: HTMLElement) => {
		flyer.remove()
		flyers.delete(flyer)
		if (flyers.size > 0) return
		scroller?.removeEventListener('scroll', followScroll)
		layer.style.translate = ''
	}
	// Where a face that has landed is the person's face: in their own circle,
	// over their photograph and under their rim (and, where they are selected,
	// their ring and check), so that it is theirs to carry: it swells with
	// them, scrolls with them, and goes where the grid takes them. The circle
	// is React's; this box in it is not, and is taken out again from here.
	const seat = document.createElement('span')
	seat.setAttribute('aria-hidden', 'true')
	Object.assign(seat.style, {
		position: 'absolute',
		inset: '0',
		borderRadius: '50%',
		overflow: 'hidden',
		pointerEvents: 'none',
	})
	target.append(seat)

	const center = {x: to.left + to.width / 2, y: to.top + to.height / 2}
	const flights = sources
		.map(({element, rect}) => {
			const dx = center.x - (rect.left + rect.width / 2)
			const dy = center.y - (rect.top + rect.height / 2)
			return {element, rect, dx, dy, distance: Math.hypot(dx, dy)}
		})
		// The nearest goes first, so a row of faces peels off from the near end
		.sort((first, second) => first.distance - second.distance)
		.slice(0, MOST_FLYERS)
	const {beat, landings} = landingTimes(flights.map(({distance}) => clamp(380 + distance * 0.3, 440, 700)))

	flights.forEach(({element, rect, dx, dy, distance}, index) => {
		const {delay, landing} = landings[index]
		const duration = landing - delay

		// A box for each move, so each can have its own curve: across to the
		// person, out and back along the arc, and the face itself lifting and
		// coming to the person's size. The face is laid out at that size from
		// the start and drawn smaller, so that it is sharp where it is looked
		// at longest: on arrival. Under the face, the shadow of something held
		// above the page, which comes as it lifts and goes as it is set down:
		// a fade, where a shadow that grew would be painted again on every frame.
		const across = document.createElement('div')
		const arc = document.createElement('div')
		const body = document.createElement('div')
		const shade = document.createElement('div')
		const face = element.cloneNode(true) as HTMLElement
		face.removeAttribute('data-merge-source')
		for (const image of face.querySelectorAll('img')) image.decoding = 'sync'
		Object.assign(across.style, {
			position: 'absolute',
			left: `${rect.left + rect.width / 2 - to.width / 2 - box.left}px`,
			top: `${rect.top + rect.height / 2 - to.height / 2 - box.top}px`,
			width: `${to.width}px`,
			height: `${to.height}px`,
			willChange: 'transform',
		})
		Object.assign(arc.style, {width: '100%', height: '100%', willChange: 'transform'})
		Object.assign(body.style, {position: 'relative', width: '100%', height: '100%', willChange: 'transform'})
		Object.assign(shade.style, {
			position: 'absolute',
			inset: '0',
			borderRadius: '50%',
			boxShadow: `0 ${to.width * 0.1}px ${to.width * 0.26}px rgb(0 0 0 / 0.5)`,
			opacity: '0',
			willChange: 'opacity',
		})
		// (A face that stood over its neighbour was pulled in by a margin, and
		// one under the pointer was lifted by it: neither is the copy's)
		Object.assign(face.style, {
			position: 'absolute',
			inset: '0',
			width: '100%',
			height: '100%',
			margin: '0',
			flex: 'none',
			visibility: 'visible',
			scale: 'none',
			transition: 'none',
		})
		body.append(shade, face)
		arc.append(body)
		across.append(arc)
		layer.append(across)
		flyers.add(across)

		// The arc swings to the side of the line that is up the page (to the
		// line's left when it runs straight up or down), further for a longer
		// flight and a little further for each face after the first, so a
		// flock fans out and closes again. Where that would carry a face out
		// past the side of the grid (a phone's is hardly wider than the
		// flight) it swings the other way, and less if that is out too.
		let swing = clamp(distance * 0.16, 8, 56) * (1 + index * 0.1)
		let px = -dy / (distance || 1)
		let py = dx / (distance || 1)
		if (py > 0 || (Math.abs(py) < 0.05 && px > 0)) [px, py] = [-px, -py]
		const widest = rect.left + rect.width / 2 + dx * 0.4
		const half = Math.max(rect.width, to.width) / 2
		const inside = (x: number) => x - half >= box.left && x + half <= box.right
		if (!inside(widest + px * swing)) {
			if (inside(widest - px * swing)) [px, py] = [-px, -py]
			else swing *= 0.3
		}
		const start = rect.width / to.width
		const timing = {duration, delay, fill: 'both'} as const

		across.animate([{transform: 'translate(0, 0)'}, {transform: `translate(${dx}px, ${dy}px)`}], {
			...timing,
			easing: ACROSS,
		})
		arc.animate(
			[
				{transform: 'translate(0, 0)', easing: OUT},
				{transform: `translate(${px * swing}px, ${py * swing}px)`, offset: 0.42, easing: BACK},
				{transform: 'translate(0, 0)'},
			],
			timing,
		)
		body.animate(
			[
				{transform: `scale(${start})`, easing: OUT},
				{transform: `scale(${start * 1.07})`, offset: 0.16, easing: GROW},
				{transform: `scale(${LEAN})`},
			],
			timing,
		).onfinish = () => {
			// Landed: from here it is the person's face, in their circle, and
			// whoever was their face before it is under it and is taken away
			seat.replaceChildren(face)
			down(across)
		}
		shade.animate(
			[
				{opacity: 0, easing: OUT},
				{opacity: 1, offset: 0.2},
				{opacity: 1, offset: 0.72, easing: 'ease-in'},
				{opacity: 0},
			],
			timing,
		)
	})

	// The person leans in as the faces set off, which is also what says where
	// they are going; swells a little with each one taken in (many arriving
	// together are one long swell); and once the last has been their face for
	// a moment, settles as themselves. A ring goes out from them, once, as
	// the last lands.
	const last = landings[landings.length - 1].landing
	const back = last + HELD_MS
	const whole = back + 480 - LIFT_OFF_MS
	const at = (time: number) => clamp((time - LIFT_OFF_MS) / whole, 0, 1)
	const swells = beat >= 90 ? landings : landings.slice(-1)
	const taking = target.animate(
		[
			{transform: 'scale(1)', easing: 'cubic-bezier(0.45, 0, 0.55, 1)'},
			{transform: `scale(${LEAN})`, offset: at(landings[0].landing)},
			...swells.flatMap(({landing}) => [
				{transform: `scale(${LEAN})`, offset: at(landing), easing: OUT},
				{transform: `scale(${SWELL})`, offset: at(landing + (beat >= 90 ? beat * 0.5 : 70)), easing: 'ease-in-out'},
			]),
			{transform: 'scale(1.06)', offset: at(back), easing: SETTLE},
			{transform: 'scale(1)'},
		],
		{duration: whole, delay: LIFT_OFF_MS},
	)
	// (The ring is this flight's own, like the seat: it is still going out
	// when the lists change and the person is drawn again as anyone)
	const band = document.createElement('span')
	band.setAttribute('aria-hidden', 'true')
	Object.assign(band.style, {
		position: 'absolute',
		inset: '0',
		borderRadius: '50%',
		border: '1.5px solid rgb(255 255 255 / 0.8)',
		opacity: '0',
		pointerEvents: 'none',
	})
	target.prepend(band)
	const ring = band.animate(
		[
			{transform: 'scale(1)', opacity: 0},
			{transform: 'scale(1.05)', opacity: 0.6, offset: 0.16},
			{transform: 'scale(1.3)', opacity: 0},
		],
		{duration: 700, delay: last + 20, easing: OUT},
	)
	ring.onfinish = () => band.remove()

	// The last face gives way to the person's own, who has them all now. They
	// are themselves again, where they stood, before the lists change: after
	// a merge the grid often has another place for them, and a person who was
	// carried off to it mid-dissolve was never seen to come back.
	const dissolving = seat.animate([{opacity: 1}, {opacity: 0}], {
		duration: DISSOLVE_MS,
		delay: back,
		easing: 'ease-out',
		fill: 'forwards',
	})
	dissolving.onfinish = () => seat.remove()
	const landing = setTimeout(landed, back + DISSOLVE_MS * 0.75)
	// Takes the flight down where it is, for a merge that turned out not to happen
	return () => {
		clearTimeout(landing)
		taking.cancel()
		ring.cancel()
		band.remove()
		dissolving.cancel()
		seat.remove()
		for (const flyer of [...flyers]) down(flyer)
	}
}
