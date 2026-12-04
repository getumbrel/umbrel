import {ChevronDown} from 'lucide-react'
import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbLoader} from 'react-icons/tb'
import {useNavigate} from 'react-router-dom'

import {CountText} from '@/components/ui/count-text'
import {PillButton} from '@/components/ui/edge-controls'
import {Progress} from '@/components/ui/progress'
import {useScrollMemory} from '@/features/photos/components/collections/use-scroll-memory'
import {FadedScroller} from '@/features/photos/components/listing/faded-scroller'
import {ListingSurface, type Frame} from '@/features/photos/components/listing/surface'
import {
	endMergeFlight,
	flyFaces,
	mergeFlightFailed,
	openMergeStage,
	useMergeFlight,
	type MergeFlight,
} from '@/features/photos/components/people/merge-flight'
import {PeopleGrid} from '@/features/photos/components/people/people-grid'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {PersonCard} from '@/features/photos/components/people/person-card'
import {PersonSuggestionCard, STACK_SCALE, STACK_STEP} from '@/features/photos/components/people/person-suggestion'
import {Reveal} from '@/features/photos/components/people/reveal'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {personPath} from '@/features/photos/constants'
import {usePeople, usePersonSuggestions, type Person} from '@/features/photos/hooks/use-people'
import {useSearchStatus} from '@/features/photos/hooks/use-search'
import type {SearchWork} from '@/features/search/status'
import {useSearchWorkState} from '@/features/search/use-search-footnote'
import {cn} from '@/lib/utils'
import {DockSpacer} from '@/modules/desktop/dock'
import {formatNumberI18n} from '@/utils/number'

// Strong ease-out: quick to answer, long to settle
const EASE_OUT = [0.23, 1, 0.32, 1] as const

// How long the page's first frame waits, once the people are in, to learn
// what stands above them: whether faces are still being found, and whether
// there is a question to ask. All of it is asked for together and nearly
// always arrives together; past this the people are shown, and what comes
// later makes its room gently (see Reveal).
const HEAD_WAIT_MS = 350
// How long after the faces of a question answered yes have lifted off the
// next question starts to come up under them, in seconds
const NEXT_AFTER_LIFT = 0.3

// What the page said of finding faces when it was last looked at, in this
// session: a page come back to stands as it was left, from its first frame,
// until this look's own count is in. (`undefined` until there has been one.)
let lastFinding: SearchWork | null | undefined
// ... and whether the hidden people were out on their shelf: opening one of
// them and coming back is not a reason to put them away
let hiddenWereShown = false

// Everyone Photos has recognised, people with names first, then the faces
// seen most. Hidden people wait on a shelf at the end — out of the way,
// never out of reach. Above them, one question at a time, the likeliest
// first: "Is this also Anna?" — kept out of the way while people are being
// selected.
//
// Nothing here arrives by knocking the faces down a row. The page lays
// itself out once it knows what is above them, and whatever comes or goes
// while someone is looking (the finding done, a question answered) has its
// room opened and closed for it.
export function PeopleListing() {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const selection = usePhotosSelection()
	const reduceMotion = useReducedMotion() ?? false
	const visible = usePeople()
	const hidden = usePeople({hidden: true})
	// The questions are the slowest thing this page asks for (on a large
	// library, ten seconds and more) and the server answers one request at a
	// time: asked for with the rest, they held up the hidden people behind
	// them. They are asked for once both lists of people are in.
	const {
		suggestions,
		isLoading: isAsking,
		answered,
		dismiss,
	} = usePersonSuggestions({enabled: !visible.isLoading && !hidden.isLoading})
	const [suggestion, nextSuggestion] = suggestions
	// A question answered from the keyboard hands the focus on to the next
	// one, where it would otherwise fall off the page with the card. Only for
	// a moment: a question that turns up later has no claim on it.
	const answeredByKey = useRef(0)
	const takeFocus = () => {
		const taken = answeredByKey.current > 0 && performance.now() - answeredByKey.current < 4000
		answeredByKey.current = 0
		return taken
	}
	const [showHidden, setShowHidden] = useState(hiddenWereShown)
	const shelfRef = useRef<HTMLElement>(null)
	const none = visible.people.length === 0 && hidden.people.length === 0
	// How far along finding faces is, while it is under way: this page is where
	// that is said, once, whether or not anyone has been found yet
	const status = useSearchStatus()
	const counted = useSearchWorkState('people', status.data)
	// A status that could not be had has nothing to wait for
	const findingKnown = status.isError || counted.settled
	const finding = findingKnown ? counted.work : (lastFinding ?? null)
	useEffect(() => {
		if (findingKnown) lastFinding = counted.work
	}, [findingKnown, counted.work])
	// The first frame: once the people are in (with nobody to show, the hidden
	// too: they decide which page this is) and what stands above them is
	// known, or has been waited for long enough. Decided once.
	const loaded = !visible.isLoading && (visible.people.length > 0 || !hidden.isLoading)
	const headKnown = (findingKnown || lastFinding !== undefined) && !isAsking
	const [waitedOut, setWaitedOut] = useState(false)
	useEffect(() => {
		if (!loaded || headKnown) return
		const timer = setTimeout(() => setWaitedOut(true), HEAD_WAIT_MS)
		return () => clearTimeout(timer)
	}, [loaded, headKnown])
	const [ready, setReady] = useState(false)
	if (!ready && loaded && (headKnown || waitedOut)) setReady(true)
	const scrollerRef = useScrollMemory('people', ready)
	// Photos being gathered for an album follow the user here, and a cover
	// being chosen passes through: neither is people being selected, and a
	// face stays the way to that person's photos
	const selectingPeople = selection.selecting && !selection.pickingFor && !selection.coveringFor

	// A merge is shown before it is shown done (see merge-flight): while the
	// faces are in the air the grid stays as it was, whoever is leaving with
	// an empty circle, and takes up the list as it now is when they land.
	// With reduced motion nothing flies and nothing is held.
	const merge = useMergeFlight()
	const flying = merge !== null && !reduceMotion
	const before = useRef({people: visible.people, suggestion, waiting: suggestions.length - 1})
	if (!flying) before.current = {people: visible.people, suggestion, waiting: suggestions.length - 1}
	// A second merge begun while the first is in the air lands the first:
	// whoever it took is out of the list held, and not back in their place
	// with their faces still flying
	const held = useRef<MergeFlight | null>(null)
	if (held.current !== merge) {
		const landedEarly = held.current
		if (landedEarly && merge && flying) {
			before.current = {
				...before.current,
				people: before.current.people.filter(({id}) => !landedEarly.ids.includes(id)),
			}
		}
		held.current = merge
	}
	const shown = flying ? before.current.people : visible.people
	// The question does not wait for them. Its faces are copied as they lift
	// (`lifted`), and from then on the card they left is not needed: the next
	// question comes up into its place under them while they are still on
	// their way. What must not happen is the person they fly to being moved
	// from under them, so the question's room keeps the height it had
	// (`room`) until they have landed, whatever now stands in it: a card of
	// another height, or after the last question nothing at all.
	const [lifted, setLifted] = useState<{merge: MergeFlight; room: number | undefined}>()
	const aloft = flying && lifted?.merge === merge
	const asked = flying && !aloft ? before.current.suggestion : suggestion
	// ... with as many more waiting behind it as there are
	const waiting = flying && !aloft ? before.current.waiting : suggestions.length - 1
	const room = aloft ? lifted.room : undefined
	const roomRef = useRef<HTMLDivElement>(null)
	const flightLayerRef = useRef<HTMLDivElement>(null)
	useEffect(() => openMergeStage(), [])
	useLayoutEffect(() => {
		if (!merge) return
		const landed = () => endMergeFlight(merge)
		const layer = flightLayerRef.current
		if (reduceMotion || !layer) return landed()
		const height = roomRef.current?.getBoundingClientRect().height
		const stop = flyFaces({layer, scroller: scrollerRef.current, flight: merge, landed})
		setLifted({merge, room: height})
		// Whatever becomes of the flight, the grid is not left holding its breath
		const giveUp = setTimeout(landed, 2500)
		return () => {
			clearTimeout(giveUp)
			// A merge that failed shows nobody arriving
			if (mergeFlightFailed(merge)) stop()
		}
	}, [merge, reduceMotion, scrollerRef])
	// Landed: the room is the question's own again. Where that is another
	// height (a longer name, a second line) it is gone to, not jumped to.
	const heldRoom = useRef<number>(undefined)
	useLayoutEffect(() => {
		const held = heldRoom.current
		heldRoom.current = room
		const element = roomRef.current
		if (room !== undefined || held === undefined || !element || reduceMotion) return
		const height = element.getBoundingClientRect().height
		if (Math.abs(height - held) < 0.5) return
		element.animate([{height: `${held}px`}, {height: `${height}px`}], {
			duration: 260,
			easing: 'cubic-bezier(0.23, 1, 0.32, 1)',
		})
	}, [room, reduceMotion])

	// The shelf opens below everything, which on a full page is below the
	// window: it is brought up to where it can be seen, its heading under the
	// bar or as near as the page's end allows
	const toggleHidden = () => {
		hiddenWereShown = !showHidden
		setShowHidden(!showHidden)
	}
	const revealedShelf = useRef(false)
	useEffect(() => {
		const scroller = scrollerRef.current
		const shelf = shelfRef.current
		// Only when opened by hand: a shelf that was out already is where it was left
		if (!showHidden || !revealedShelf.current || !scroller || !shelf) return
		revealedShelf.current = false
		const under = Number.parseFloat(getComputedStyle(scroller).scrollPaddingTop) || 0
		const top = scroller.scrollTop + shelf.getBoundingClientRect().top - scroller.getBoundingClientRect().top - under
		scroller.scrollTo({top, behavior: reduceMotion ? 'auto' : 'smooth'})
	}, [showHidden, reduceMotion, scrollerRef])

	// Who is in which list, for a face leaving one to be shown going to the other
	const hiddenIds = useMemo(() => new Set(hidden.people.map(({id}) => id)), [hidden.people])
	const visibleIds = useMemo(() => new Set(visible.people.map(({id}) => id)), [visible.people])
	const openPerson = useCallback((personId: string) => navigate(personPath(personId)), [navigate])
	const card = (person: Person) => (
		<PersonCard
			person={person}
			merging={
				!flying
					? undefined
					: merge.into === person.id
						? 'receiving'
						: merge.ids.includes(person.id)
							? 'leaving'
							: undefined
			}
			// Hidden people aren't merged or hidden again: selection is the visible grid's
			selecting={selectingPeople && !person.isHidden}
			selected={selection.ids.has(person.id)}
			onOpen={openPerson}
			onToggle={selection.toggle}
		/>
	)

	return (
		<ListingSurface>
			{(frame) =>
				none && visible.isError ? (
					<LoadFailed frame={frame} onRetry={() => void visible.refetch()} />
				) : !ready ? (
					// The spinner is for the people on their way. The moment after,
					// spent learning what stands above them, is left empty: a
					// spinner shown for a frame or two is only a flicker.
					<div className='flex h-full items-center justify-center' style={{paddingTop: frame.inset}}>
						{!loaded && <TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />}
					</div>
				) : none ? (
					<NoPeople frame={frame} finding={finding} />
				) : (
					<div className='relative h-full'>
						<FadedScroller ref={scrollerRef} frame={frame}>
							<div style={{paddingTop: frame.inset + 6}}>
								{/* Above the people found so far: how far along finding them
							    is comes first, and they move up into its place when it goes */}
								<Reveal>{finding && <FindingFaces work={finding} className='px-2 pb-8' />}</Reveal>
								<Reveal>
									{(asked || room !== undefined) && !selection.selecting && (
										<div ref={roomRef} className='relative px-2 pb-7' style={{height: room}}>
											{/* The questions are a stack, the likeliest on top and the
											    edges of those waiting under it. Answered, the top one
											    goes and the next comes up into its place from where its
											    edge showed: one step forward for the whole stack. */}
											<AnimatePresence mode='popLayout' initial={false}>
												{asked && (
													<motion.div
														key={asked.candidate.id}
														style={{originY: 1}}
														initial={reduceMotion ? {opacity: 0} : {opacity: 0, y: STACK_STEP, scale: STACK_SCALE}}
														animate={{
															opacity: 1,
															y: 0,
															scale: 1,
															// (Under faces lifting off the card before it, a
															// beat later: they are seen to go before it comes)
															transition: {
																duration: 0.32,
																ease: EASE_OUT,
																delay: aloft ? NEXT_AFTER_LIFT : 0,
																opacity: {
																	duration: 0.2,
																	ease: 'easeOut',
																	delay: 0.05 + (aloft ? NEXT_AFTER_LIFT : 0),
																},
															},
														}}
														exit={{
															opacity: 0,
															scale: reduceMotion ? 1 : 0.97,
															transition: {duration: 0.1, ease: 'easeOut'},
														}}
													>
														<PersonSuggestionCard
															suggestion={asked}
															waiting={waiting}
															known={shown.find(({id}) => id === asked.person.id)}
															onDismiss={dismiss}
															onAnswered={answered}
															onAnsweredByKey={() => {
																answeredByKey.current = performance.now()
															}}
															takeFocus={takeFocus}
														/>
													</motion.div>
												)}
											</AnimatePresence>
										</div>
									)}
								</Reveal>
								{/* The question after this one, fetched ahead: its faces are there when it is put */}
								{nextSuggestion && (
									<div hidden>
										{nextSuggestion.candidate.faces.slice(0, 4).map((face, index) => (
											<PersonAvatar key={index} person={{cover: face}} size={96} detail />
										))}
									</div>
								)}
								<PeopleGrid people={shown} movedAway={hiddenIds} toward='down'>
									{card}
								</PeopleGrid>
							</div>
							{hidden.people.length > 0 && (
								<section ref={shelfRef} className='mt-10 px-2'>
									<button
										type='button'
										aria-expanded={showHidden}
										onClick={() => {
											revealedShelf.current = !showHidden
											toggleHidden()
										}}
										className='-ml-2 flex items-center gap-1 rounded-lg px-2 py-1 text-12 font-medium text-white/40 outline-hidden transition-colors hover:text-white/70 focus-visible:bg-white/8 focus-visible:text-white/70'
									>
										{/* The count rolls as someone is hidden or brought back: where they went */}
										<CountText
											text={t('photos-people.hidden-from-people', {count: hidden.people.length})}
											number={String(hidden.people.length)}
										/>
										<ChevronDown
											className={cn(
												'size-3.5 transition-transform duration-200 motion-reduce:transition-none',
												showHidden && 'rotate-180',
											)}
										/>
									</button>
									{/* At its full height from the first frame, so there is
								    somewhere to scroll to; put away by closing */}
									<Reveal openAtOnce>
										{showHidden && (
											<PeopleGrid people={hidden.people} movedAway={visibleIds} toward='up' className='px-0 pt-4'>
												{card}
											</PeopleGrid>
										)}
									</Reveal>
								</section>
							)}
							{/* Room at the end: for the last row to clear the dock the surface runs beneath */}
							<DockSpacer />
						</FadedScroller>
						{/* Where faces fly during a merge: over the grid, still while it
					    scrolls, and nothing in it can be touched */}
						<div ref={flightLayerRef} aria-hidden className='pointer-events-none absolute inset-0 overflow-clip' />
					</div>
				)
			}
		</ListingSurface>
	)
}

// How many of the library's photos and videos have been looked through for
// faces: a hairline of it, and the count under it. The bar carries the words
// for a screen reader, which is not read them again from the line. The line
// is one line whatever it has to count: held to the bar's width, a library of
// tens of thousands broke it in two, and it grew a line as the count did.
function FindingFaces({work, className}: {work: SearchWork; className?: string}) {
	const {t, i18n} = useTranslation()
	const format = (n: number) => formatNumberI18n({n, showDecimals: false, locale: i18n.language})
	const percent = new Intl.NumberFormat(i18n.language, {style: 'percent'}).format(work.percent / 100)
	const label = t('photos-people.finding-faces', {
		completed: format(work.completed),
		total: format(work.total),
		percent,
	})
	return (
		<div data-people-finding className={cn('flex w-full flex-col items-center gap-2', className)}>
			<Progress
				value={work.percent}
				aria-label={label}
				className='h-1 w-52 max-w-full bg-white/8 [&>div]:bg-white/60 [&>div]:duration-500 [&>div]:ease-out [&>div]:motion-reduce:transition-none'
			/>
			<p aria-hidden className='max-w-full truncate text-center text-12 text-white/40 tabular-nums'>
				{label}
			</p>
		</div>
	)
}

// Nobody yet. Faces are found as Search reads the library, so on a new
// library this page is simply early: say so, and show how far along the
// finding is while it runs. Three empty circles stand where the faces will.
function NoPeople({frame, finding}: {frame: Frame; finding: SearchWork | null}) {
	const {t} = useTranslation()
	const {data: status} = useSearchStatus()
	// Only a device that cannot run the models never will have faces: a list
	// that could not be fetched is another screen (LoadFailed)
	const unsupported = status?.reason === 'unsupported-device'

	return (
		<div
			className='flex h-full flex-col items-center justify-center gap-1 p-6 text-center'
			style={{paddingTop: frame.inset}}
		>
			<div aria-hidden className='mb-4 flex items-end -space-x-3'>
				<span className='size-12 rounded-full bg-white/[0.035] ring-1 ring-white/6 ring-inset' />
				<span className='z-10 size-16 rounded-full bg-white/[0.06] ring-1 ring-white/8 backdrop-blur-sm ring-inset' />
				<span className='size-12 rounded-full bg-white/[0.035] ring-1 ring-white/6 ring-inset' />
			</div>
			<p className='text-15 font-medium text-white/80'>{t('photos-people.empty-title')}</p>
			<p className='max-w-sm text-13 text-white/50'>
				{unsupported
					? t('photos-people.empty-unsupported')
					: status?.reason === 'starting'
						? t('photos-people.empty-starting')
						: t('photos-people.empty-description')}
			</p>
			{/* Its room opens under the words, which rise to stay centred: gently, not at a jump */}
			<Reveal className='self-stretch'>{finding && <FindingFaces work={finding} className='pt-4' />}</Reveal>
		</div>
	)
}

// The list could not be fetched. That says nothing about the people in it,
// so it claims nothing about them: only that it failed, and a way to ask again.
function LoadFailed({frame, onRetry}: {frame: Frame; onRetry: () => void}) {
	const {t} = useTranslation()
	return (
		<div
			className='flex h-full flex-col items-center justify-center gap-1 p-6 text-center'
			style={{paddingTop: frame.inset}}
		>
			<p className='text-15 font-medium text-white/80'>{t('photos-people.load-failed-title')}</p>
			<p className='max-w-sm text-13 text-white/50'>{t('photos-people.load-failed-description')}</p>
			<div className='mt-3'>
				<PillButton className='backdrop-blur-sm' onClick={onRetry}>
					{t('try-again')}
				</PillButton>
			</div>
		</div>
	)
}
