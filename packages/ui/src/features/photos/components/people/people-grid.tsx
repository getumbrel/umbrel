import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useEffect, useLayoutEffect, useRef, type ReactNode} from 'react'

import type {Person} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {tw} from '@/utils/tw'

// Faces a little larger than a default tile: a person is recognised by their
// face, and a small circle of one is a guess. Side room so a card lifting on
// hover isn't clipped at the scroller's edges.
const gridClass = tw`grid grid-cols-[repeat(auto-fill,minmax(104px,1fr))] gap-x-4 gap-y-6 px-2 md:grid-cols-[repeat(auto-fill,minmax(132px,1fr))] md:gap-x-6 md:gap-y-7 xl:grid-cols-[repeat(auto-fill,minmax(148px,1fr))]`

// Strong ease-out: quick to answer, long to settle
const EASE_OUT = [0.23, 1, 0.32, 1] as const
// Past this many people the others are not glided to their new places:
// most of them are out of sight, and measuring a couple of hundred to move
// them made the frame a change lands in about a third longer (150ms against
// 100 to 135ms with 222 people). Whoever arrives or leaves is still shown
// doing so.
const MOST_GLIDED = 120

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
	const glide = !reduceMotion && people.length <= MOST_GLIDED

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
	useEffect(() => {
		const grid = gridRef.current
		if (!grid) return
		// A window resized changes the height too, and is nothing to animate
		const observer = new ResizeObserver(() => {
			height.current = grid.offsetHeight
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
	}, [])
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
				<AnimatePresence mode='popLayout' initial={false} custom={movedAway}>
					{people.map((person) => {
						// After the others have begun to part, and after whoever arrived before
						const wait = 0.1 + Math.min(Math.max(arriving.indexOf(person.id), 0), 8) * 0.05
						return (
							<motion.div
								key={person.id}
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
										reduceMotion
											? {opacity: 0, transition: {duration: 0.16, ease: 'easeOut'}}
											: moved.has(person.id)
												? {
														opacity: 0,
														scale: 0.78,
														y: toward === 'down' ? 24 : -24,
														transition: {duration: 0.3, ease: DROP, opacity: {duration: 0.3, ease: DROP_OUT_OF_SIGHT}},
													}
												: {opacity: 0, scale: 0.94, transition: {duration: 0.16, ease: 'easeOut'}},
								}}
								initial='small'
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
			</div>
			<div ref={spacerRef} aria-hidden />
		</>
	)
}
