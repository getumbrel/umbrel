import {useSyncExternalStore} from 'react'

// A merge, shown: the faces of whoever is being folded in lift from where
// they are (their circle in the grid, the faces in a question about them),
// arc across to the person they are becoming and are taken in; that person
// swells a little as they arrive, a ring goes out from them, and their count
// rolls up. Then the grid closes ranks. A merge is rare, cannot be undone and
// was just confirmed: it is the one moment on this page that is an event, and
// seeing who went where is also how it is checked.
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
// Between one face leaving and the next, while there are few; many share 220ms
const STAGGER_MS = 55
// How much of its flight a face has flown when it is taken in: it fades over the rest
const TAKEN_IN = 0.86
// Faces move across the page: slow away, fast across, slow in
const ACROSS = 'cubic-bezier(0.6, 0, 0.3, 1)'
// The swing of the arc: out to its widest and back
const OUT = 'cubic-bezier(0.33, 1, 0.68, 1)'
const BACK = 'cubic-bezier(0.32, 0, 0.67, 0)'
// The person settling after taking them in, a touch past rest and back
const SETTLE = 'cubic-bezier(0.3, 1.45, 0.6, 1)'

const clamp = (value: number, least: number, most: number) => Math.min(most, Math.max(least, value))

// Runs the flight in `layer`, a box over the grid that does not scroll and
// clips what leaves it. `landed` is called once, as the last face is taken
// in: the moment the lists may change. Only transforms and opacity move, on
// copies of the faces, so nothing is laid out or painted again while they fly
// and the frames are the compositor's. Positions are read once, at the start.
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
	if (!target || sources.length === 0) {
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

	const to = target.getBoundingClientRect()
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
	const step = flights.length > 1 ? Math.min(STAGGER_MS, 220 / (flights.length - 1)) : 0

	let firstIn = Infinity
	let lastIn = 0
	flights.forEach(({element, rect, dx, dy, distance}, index) => {
		const duration = clamp(380 + distance * 0.3, 440, 700)
		const delay = LIFT_OFF_MS + index * step
		firstIn = Math.min(firstIn, delay + duration * TAKEN_IN)
		lastIn = Math.max(lastIn, delay + duration * TAKEN_IN)

		// A box for each move, so each can have its own curve: across to the
		// person, out and back along the arc, and the face itself lifting,
		// shrinking and going. Under the face, the shadow of something held
		// above the page, which comes as it lifts: a fade, where a shadow
		// that grew would be painted again on every frame.
		const across = document.createElement('div')
		const arc = document.createElement('div')
		const body = document.createElement('div')
		const shade = document.createElement('div')
		const face = element.cloneNode(true) as HTMLElement
		face.removeAttribute('data-merge-source')
		for (const image of face.querySelectorAll('img')) image.decoding = 'sync'
		Object.assign(across.style, {
			position: 'absolute',
			left: `${rect.left - box.left}px`,
			top: `${rect.top - box.top}px`,
			width: `${rect.width}px`,
			height: `${rect.height}px`,
			willChange: 'transform',
		})
		Object.assign(arc.style, {width: '100%', height: '100%', willChange: 'transform'})
		Object.assign(body.style, {position: 'relative', width: '100%', height: '100%', willChange: 'transform, opacity'})
		Object.assign(shade.style, {
			position: 'absolute',
			inset: '0',
			borderRadius: '50%',
			boxShadow: `0 ${rect.width * 0.12}px ${rect.width * 0.3}px rgb(0 0 0 / 0.5)`,
			opacity: '0',
			willChange: 'opacity',
		})
		// (A face that stood over its neighbour was pulled in by a margin, which is not the copy's)
		Object.assign(face.style, {
			position: 'relative',
			width: '100%',
			height: '100%',
			margin: '0',
			flex: 'none',
			visibility: 'visible',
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
		const inside = (x: number) => x - rect.width / 2 >= box.left && x + rect.width / 2 <= box.right
		if (!inside(widest + px * swing)) {
			if (inside(widest - px * swing)) [px, py] = [-px, -py]
			else swing *= 0.3
		}
		const end = clamp((to.width * 0.4) / rect.width, 0.12, 0.6)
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
				{transform: 'scale(1)', opacity: 1, easing: OUT},
				{transform: 'scale(1.07)', opacity: 1, offset: 0.16, easing: 'cubic-bezier(0.45, 0, 0.55, 1)'},
				{transform: `scale(${end * 1.5})`, opacity: 1, offset: TAKEN_IN - 0.08, easing: 'ease-in'},
				{transform: `scale(${end})`, opacity: 0},
			],
			timing,
		).onfinish = () => down(across)
		shade.animate([{opacity: 0, easing: OUT}, {opacity: 1, offset: 0.2}, {opacity: 1}], timing)
	})

	// The person leans in as the faces set off, which is also what says where
	// they are going; takes them in, up as the first arrives and held while
	// the rest do; and settles once the last has. A ring goes out from them, once.
	const held = lastIn - firstIn
	const lean = firstIn - LIFT_OFF_MS
	const rise = 130
	const settle = 460
	const whole = lean + rise + held + settle
	const taking = target.animate(
		[
			{transform: 'scale(1)', easing: 'cubic-bezier(0.45, 0, 0.55, 1)'},
			{transform: 'scale(1.03)', offset: lean / whole, easing: OUT},
			{transform: 'scale(1.08)', offset: (lean + rise) / whole, easing: 'linear'},
			{transform: 'scale(1.065)', offset: (lean + rise + held) / whole, easing: SETTLE},
			{transform: 'scale(1)'},
		],
		{duration: whole, delay: LIFT_OFF_MS},
	)
	const ring = target.querySelector<HTMLElement>('[data-merge-ring]')?.animate(
		[
			{transform: 'scale(1)', opacity: 0},
			{transform: 'scale(1.05)', opacity: 0.6, offset: 0.16},
			{transform: 'scale(1.3)', opacity: 0},
		],
		{duration: 700, delay: firstIn + 20, easing: OUT},
	)

	const landing = setTimeout(landed, lastIn)
	// Takes the flight down where it is, for a merge that turned out not to happen
	return () => {
		clearTimeout(landing)
		taking.cancel()
		ring?.cancel()
		for (const flyer of [...flyers]) down(flyer)
	}
}
