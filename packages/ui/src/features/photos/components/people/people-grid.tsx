import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useCallback, useEffect, useLayoutEffect, useRef, useState, type ReactNode} from 'react'

import type {Person} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {tw} from '@/utils/tw'

// Faces a little larger than a default tile: a person is recognised by their
// face, and a small circle of one is a guess. Side room so a card lifting on
// hover isn't clipped at the scroller's edges.
const gridClass = tw`grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-x-4 gap-y-6 px-2 md:grid-cols-[repeat(auto-fill,minmax(132px,1fr))] md:gap-x-6 md:gap-y-7 xl:grid-cols-[repeat(auto-fill,minmax(148px,1fr))]`

// Strong ease-out: quick to answer, long to settle
const EASE_OUT = [0.23, 1, 0.32, 1] as const
// From this many people on, only those near the window are drawn. A library
// can know a couple of thousand faces, and drawn all at once they held the
// page for seconds (1,645 of them: 2.9s) and asked for every one's picture
// (74MB), for a screenful looked at. Fewer than this are simply all drawn.
const WINDOWED_FROM = 80
// How many rows past the window's edges are kept drawn, so a scroll arrives on faces
const ROWS_AHEAD = 3
// How many are drawn before the grid has been measured (the first time only)
const FIRST_DRAWN = 48

// How the grid last laid itself out: a page come back to is put back where it
// was scrolled to before it is painted, and has to be its full height by then
type Layout = {columns: number; pitch: number; gap: number}
let lastLayout: Layout | undefined

// Something let go of: it falls from the first frame and gathers speed, and
// is still there to be seen falling for most of the way before it goes
const DROP = [0.4, 0, 0.7, 0.6] as const
const DROP_OUT_OF_SIGHT = [0.7, 0, 0.9, 0.6] as const

// A grid of people in their places. Who is here, and where, changes while it
// is looked at: by the user's own hand (a name given sorts someone up among
// the named, a merge or a hide takes someone out) and by faces still being
// found. A face that simply turned up, went, or stood somewhere else would
// have to be looked for, so each change is shown as what it is:
//
//   someone new    their neighbours part, and they pop into the room made:
//                  up from small and a touch past their size, as a thing
//                  set down does. Several at once come one after another.
//   someone moved  to the other list (hidden, to the shelf below; brought
//                  back, to the grid above) lets go and drops out that way,
//                  and arrives there as someone new.
//   someone gone   for any other reason fades where they stood.
//   everyone else  glides to their new place.
//
// These happen often (a library being read finds someone every few
// seconds, strangers are hidden a dozen at a time), so they are short and
// stay where the change is: nothing crosses the page, as a merge's faces do.
// Only a change of who is in the grid, or of their order, is animated: a
// window resized or room made above lays the faces out at once, and so does
// the page as it opens. With reduced motion faces fade in and out in place.
//
// A long grid is a window on itself (see WINDOWED_FROM): the rows near what
// is scrolled to are drawn, between two blocks as tall as the rows that are
// not. Every card is the same height, so a row's place is its number times
// the pitch, and who comes and goes with the scrolling does so without
// ceremony: only a change in who there is to show is an arrival or a leaving.
export function PeopleGrid({
	people,
	movedAway,
	toward,
	className,
	children,
}: {
	people: readonly Person[]
	// Everyone in the other list: whoever leaves this one and is found there has moved, not gone
	movedAway: ReadonlySet<string>
	// Which way the other list lies
	toward: 'down' | 'up'
	className?: string
	children: (person: Person) => ReactNode
}) {
	const reduceMotion = useReducedMotion() ?? false
	const order = people.map(({id}) => id).join()
	// Who was here at the last look, to tell who is new. Nobody is on the first.
	const known = useRef<ReadonlySet<string>>(undefined)
	const arriving = known.current ? people.filter(({id}) => !known.current!.has(id)).map(({id}) => id) : []
	// ... and whether anyone has dropped out to the other list: the rest wait
	// for them to be out of the way before closing ranks, where closing at
	// once slid a neighbour over whoever was still on their way out. (Someone
	// merged away has flown already, and nothing waits for a fade.)
	const here = new Set(people.map(({id}) => id))
	const someoneDropped =
		known.current !== undefined && [...known.current].some((id) => !here.has(id) && movedAway.has(id))
	useEffect(() => {
		known.current = new Set(order.split(','))
	}, [order])
	const glide = !reduceMotion

	// A grid that loses a row gets shorter at once, and scrolled to its end
	// the page is pulled down by a row in one frame. The length is given back
	// over the time the faces take to close ranks: a spacer after the grid
	// starts as tall as what was lost and closes with them. The page is put
	// back where it was scrolled to as well: the shorter grid has been laid
	// out once by then (to be measured), and that alone pulls it down.
	const gridRef = useRef<HTMLDivElement>(null)
	const spacerRef = useRef<HTMLDivElement>(null)
	const height = useRef<number>(undefined)
	const scrolled = useRef<{scroller: HTMLElement; top: number}>(undefined)
	// The window on a long grid: how it is laid out (columns, and a row's
	// pitch), and which rows are near what is scrolled to
	const windowed = people.length >= WINDOWED_FROM
	const [layout, setLayout] = useState(lastLayout)
	const [rows, setRows] = useState({from: 0, to: 0})
	const measure = useCallback(() => {
		const grid = gridRef.current
		const card = grid?.querySelector<HTMLElement>('[data-person]')
		if (!grid || !card) return
		const style = getComputedStyle(grid)
		const gap = Number.parseFloat(style.rowGap) || 0
		const next = {columns: style.gridTemplateColumns.split(' ').length, pitch: card.offsetHeight + gap, gap}
		lastLayout = next
		setLayout((was) => (was && was.columns === next.columns && was.pitch === next.pitch ? was : next))
	}, [])
	const look = useCallback(() => {
		const grid = gridRef.current
		const scroller = grid?.closest<HTMLElement>('.umbrel-photos-scroller')
		if (!grid || !scroller || !layout) return
		const top = grid.getBoundingClientRect().top - scroller.getBoundingClientRect().top
		const from = Math.max(0, Math.floor(-top / layout.pitch) - ROWS_AHEAD)
		const to = Math.max(from + 1, Math.ceil((scroller.clientHeight - top) / layout.pitch) + ROWS_AHEAD)
		setRows((was) => (was.from === from && was.to === to ? was : {from, to}))
	}, [layout])
	// Measured and looked at before anything is painted, and before the page
	// is put back where it was scrolled to (the listing's own layout effect,
	// which runs after this one): the grid is its full height from the start
	useLayoutEffect(() => {
		if (windowed) measure()
	}, [windowed, measure])
	useLayoutEffect(() => {
		if (!windowed || !layout) return
		look()
		const scroller = gridRef.current?.closest<HTMLElement>('.umbrel-photos-scroller')
		scroller?.addEventListener('scroll', look, {passive: true})
		return () => scroller?.removeEventListener('scroll', look)
	}, [windowed, layout, look, people.length])
	const total = layout ? Math.ceil(people.length / layout.columns) : 0
	const from = Math.min(rows.from, Math.max(0, total - 1))
	const to = Math.min(Math.max(rows.to, from + 1), total)
	const drawn = !windowed
		? people
		: layout
			? people.slice(from * layout.columns, to * layout.columns)
			: people.slice(0, FIRST_DRAWN)
	// The rows not drawn, as room: a block across the grid before and after
	// (less the gap the grid puts beside it)
	const room = (count: number) =>
		windowed && layout && count > 0 ? (
			<div aria-hidden className='col-span-full' style={{height: count * layout.pitch - layout.gap}} />
		) : null
	// Everyone there is, for a face that leaves the window to be told from one that has gone
	const everyone = useRef(here)
	everyone.current = here

	useEffect(() => {
		const grid = gridRef.current
		if (!grid) return
		// A window resized changes the height too, and is nothing to animate
		const observer = new ResizeObserver(() => {
			height.current = grid.offsetHeight
			if (windowed) {
				measure()
				look()
			}
		})
		observer.observe(grid)
		// Where the listing is scrolled to, as of the last time it said so
		const scroller = grid.closest<HTMLElement>('.umbrel-photos-scroller')
		if (!scroller) return () => observer.disconnect()
		const at = {scroller, top: scroller.scrollTop}
		scrolled.current = at
		const follow = () => {
			at.top = scroller.scrollTop
		}
		scroller.addEventListener('scroll', follow, {passive: true})
		return () => {
			observer.disconnect()
			scroller.removeEventListener('scroll', follow)
		}
	}, [windowed, measure, look])
	useLayoutEffect(() => {
		const grid = gridRef.current
		if (!grid) return
		const was = height.current
		const now = grid.offsetHeight
		height.current = now
		if (was === undefined || was <= now || !glide) return
		spacerRef.current?.animate([{height: `${was - now}px`}, {height: '0px'}], {
			duration: 360,
			delay: someoneDropped ? 240 : 0,
			easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
			fill: 'backwards',
		})
		const at = scrolled.current
		if (at && at.scroller.scrollTop !== at.top) at.scroller.scrollTop = at.top
		// Only a change of who is here: `someoneDropped` and `glide` are read as they are then
	}, [order])

	return (
		<>
			<div ref={gridRef} className={cn(gridClass, 'relative', className)}>
				{room(layout && windowed ? from : 0)}
				<AnimatePresence mode='popLayout' initial={false} custom={movedAway}>
					{drawn.map((person) => {
						const arrives = arriving.includes(person.id)
						// After the others have begun to part, and after whoever arrived before
						const wait = 0.1 + Math.min(Math.max(arriving.indexOf(person.id), 0), 8) * 0.05
						return (
							<motion.div
								key={person.id}
								data-person
								className='min-w-0'
								// About the circle, not the name under it
								style={{originX: 0.5, originY: 0.38}}
								layout={glide ? 'position' : false}
								layoutDependency={order}
								custom={movedAway}
								variants={{
									small: reduceMotion ? {opacity: 0} : {opacity: 0, scale: 0.6},
									here: {
										opacity: 1,
										scale: 1,
										transition: {
											opacity: {duration: 0.2, ease: 'easeOut', delay: wait},
											scale: reduceMotion ? {duration: 0} : {type: 'spring', duration: 0.55, bounce: 0.38, delay: wait},
										},
									},
									gone: (moved: ReadonlySet<string>) =>
										// Scrolled out of the window, not gone: nothing to show
										everyone.current.has(person.id)
											? {opacity: 0, transition: {duration: 0}}
											: reduceMotion
												? {opacity: 0, transition: {duration: 0.16, ease: 'easeOut'}}
												: moved.has(person.id)
													? {
															opacity: 0,
															scale: 0.78,
															y: toward === 'down' ? 24 : -24,
															transition: {
																duration: 0.3,
																ease: DROP,
																opacity: {duration: 0.3, ease: DROP_OUT_OF_SIGHT},
															},
														}
													: {opacity: 0, scale: 0.94, transition: {duration: 0.16, ease: 'easeOut'}},
								}}
								// Only someone new arrives: a face scrolled to was there all along
								initial={arrives ? 'small' : false}
								animate='here'
								exit='gone'
								transition={{
									layout: {duration: 0.36, ease: EASE_OUT, delay: someoneDropped && !reduceMotion ? 0.24 : 0},
								}}
							>
								{children(person)}
							</motion.div>
						)
					})}
				</AnimatePresence>
				{room(layout && windowed ? total - to : 0)}
			</div>
			<div ref={spacerRef} aria-hidden />
		</>
	)
}
