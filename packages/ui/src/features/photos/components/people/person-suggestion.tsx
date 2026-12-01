import {useReducedMotion} from 'motion/react'
import {useEffect, useLayoutEffect, useRef, useState, type MouseEvent} from 'react'
import {useTranslation} from 'react-i18next'
import {useNavigate} from 'react-router-dom'

import {toast} from '@/components/ui/toast'
import {failMergeFlight, flightSource, startMergeFlight} from '@/features/photos/components/people/merge-flight'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {personPath} from '@/features/photos/constants'
import {usePeopleActions, type Person, type PersonSuggestion} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'

// Stands in for the name while the question is put together: the sentence
// is cut at it, so the person can stand in it as their face and their name
// wherever a language puts them
const NAME = '\u0001'

// The questions are shown as a stack: each one waiting shows its bottom edge
// under the one above, this much lower and this much smaller, as a card
// further back does. The page brings the next one up from that place.
export const STACK_STEP = 7
export const STACK_SCALE = 0.955
// No more edges than this: a stack is deep after two, however many wait
const STACK_DEPTH = 2
// The card's corners
const RADIUS = 26

// The room between the question and its answers
const GAP = 20
// A confirmation is not taken this soon after it is asked for: the second
// click of a double click on Yes lands on it, and so does a key held down
const ARMED_AFTER_MS = 400
// How much of its two margins together the confirmation gives up before the
// card is made to grow for it
const SPARE_IN_MARGINS = 12
// The button growing over the question: quick away, long to settle
const GROW = '380ms cubic-bezier(0.32, 0.72, 0, 1)'

// "Is this also Anna?", at the head of the People grid: the clearest faces
// of someone unnamed whom recognition takes for Anna seen at another age or
// from another side, and two answers. The faces are what is being asked
// about, so they are the size a face is told by, and Anna stands in the
// question with her own face: the two can be compared without leaving the
// card. Recognition only ever asks — siblings look alike, and two people
// made one can't be told apart again — so yes is the user's merge, and is
// asked once more, where it was said: the question gives way and Yes grows
// over its place to read "Confirm this is Anna?", for a second
// press. Nothing comes up over the page, the faces being judged stay in
// sight, and the pointer is already where the answer is. Anything else is a
// way back out: a click elsewhere, Escape, the focus moved on. No is
// remembered for good — and the next question takes this one's place under
// the pointer, so the second click of a double click is not an answer to it.
// The faces open the person's photos, for a closer look before answering.
//
// Laid out by the room it is given, not by the window: in a row where there
// is a row's width, centred over the grid as the word on finding faces is
// above it, and where there is not (a phone, a narrow window) the faces
// across the card with the question and its answers under them.
export function PersonSuggestionCard({
	suggestion,
	waiting = 0,
	known,
	onDismiss,
	onAnswered,
	onAnsweredByKey,
	takeFocus,
}: {
	suggestion: PersonSuggestion
	// How many more questions wait behind this one
	waiting?: number
	// The person asked about, as People lists them, for their face
	known?: Person
	onDismiss: (input: {id: string; candidateId: string}) => Promise<unknown>
	// Takes the question off the list as soon as it is answered
	onAnswered: (candidateId: string) => void
	// The answer came from the keyboard: the focus will want somewhere to go
	onAnsweredByKey?: () => void
	// Whether this question is the one to take it (asked once, as it is put)
	takeFocus?: () => boolean
}) {
	const {t, i18n} = useTranslation()
	const navigate = useNavigate()
	const {mergePeople} = usePeopleActions()
	const reduceMotion = useReducedMotion() ?? false
	const {person, candidate} = suggestion
	const title = t('photos-people.suggestion-title', {name: person.name})
	const [before, after] = t('photos-people.suggestion-title', {name: NAME}).split(NAME)
	const confirmTitle = t('photos-people.suggestion-confirm', {name: person.name})
	const [confirmBefore, confirmAfter] = t('photos-people.suggestion-confirm', {name: NAME}).split(NAME)
	const count = t('photos-collections.count', {
		count: candidate.count,
		formattedCount: formatNumberI18n({n: candidate.count, showDecimals: false, locale: i18n.language}),
	})
	const failed = () => toast.error(t('photos-selection.failed'), {area: 'photos'})

	// Once yes is confirmed these faces are the ones that fly: copies lift off
	// from where they stand (see merge-flight), so here they are gone at once,
	// and the card with them. It stays gone: it keeps its room until they have
	// landed and is then taken away, and must not show again on its way out.
	// Only a merge that failed brings the question back.
	const [flown, setFlown] = useState(false)

	// Yes, asked once more in place. The question's room and the button's are
	// measured as the confirmation is asked for (`room`), and from then until
	// it is over both are given their widths outright: the question closes to
	// nothing as the button grows by as much, at one pace, so No beside them
	// never moves. Where the words need more than the question leaves (most
	// languages, most names) the card grows by the rest, while it has room to;
	// past that the name is what gives. First `primed` at the widths as they
	// stand, for the change to `confirming` to have something to move from;
	// `reverting` on the way back, until the widths are the layout's own again.
	const [phase, setPhase] = useState<'asking' | 'primed' | 'confirming' | 'reverting'>('asking')
	const [room, setRoom] = useState<{ask: number; yes: number; grown: number; margin: number}>()
	const confirming = phase === 'confirming'
	const askRef = useRef<HTMLDivElement>(null)
	const yesRef = useRef<HTMLButtonElement>(null)
	const wordsRef = useRef<HTMLSpanElement>(null)
	const sectionRef = useRef<HTMLElement>(null)
	const cardRef = useRef<HTMLDivElement>(null)
	const armedAt = useRef(0)
	const ask = () => {
		const [question, button, words, section, card] = [
			askRef.current,
			yesRef.current,
			wordsRef.current,
			sectionRef.current,
			cardRef.current,
		]
		if (!question || !button || !words || !section || !card) return
		// To the fraction of a pixel: a width rounded is No moved by the difference
		const wide = (element: HTMLElement) => element.getBoundingClientRect().width
		const style = getComputedStyle(button)
		const padding = Number.parseFloat(style.paddingLeft) + Number.parseFloat(style.paddingRight)
		const freed = wide(button) + GAP + wide(question)
		// What the card may grow by: the room beside it
		const spare = Math.max(0, wide(section) - wide(card))
		// Short of room by no more than its own margins can spare, the button
		// keeps to the question's room and the words sit a little closer to its
		// ends: the card growing by a few pixels is everything in it nudged
		const needed = Math.ceil(wide(words) + padding)
		const grown = needed - freed <= SPARE_IN_MARGINS ? freed : Math.min(needed, freed + spare)
		setRoom({
			ask: wide(question),
			yes: wide(button),
			grown,
			margin: Math.max((padding - SPARE_IN_MARGINS) / 2, Math.min(padding / 2, (grown - wide(words)) / 2)),
		})
		setPhase('primed')
	}
	useLayoutEffect(() => {
		if (phase !== 'primed') return
		// The widths as they stand are laid out before they change
		void yesRef.current?.offsetWidth
		armedAt.current = performance.now()
		setPhase('confirming')
	}, [phase])
	const backOut = () => setPhase((now) => (now === 'confirming' || now === 'primed' ? 'reverting' : now))
	useEffect(() => {
		if (phase !== 'reverting') return
		const settled = setTimeout(
			() => {
				setPhase('asking')
				setRoom(undefined)
			},
			reduceMotion ? 0 : 400,
		)
		return () => clearTimeout(settled)
	}, [phase, reduceMotion])
	// The ways back out, while the confirmation is up
	useEffect(() => {
		if (!confirming) return
		const elsewhere = (event: PointerEvent) => {
			if (!yesRef.current?.contains(event.target as Node)) backOut()
		}
		const escape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape') return
			// This Escape is the confirmation's, not the window's behind it
			event.stopPropagation()
			event.preventDefault()
			backOut()
		}
		// The widths were measured for the window as it was
		const resized = () => {
			setPhase('asking')
			setRoom(undefined)
		}
		document.addEventListener('pointerdown', elsewhere, true)
		document.addEventListener('keydown', escape, true)
		window.addEventListener('resize', resized)
		return () => {
			document.removeEventListener('pointerdown', elsewhere, true)
			document.removeEventListener('keydown', escape, true)
			window.removeEventListener('resize', resized)
		}
	}, [confirming])

	// (A click's `detail` is its place in a run of clicks; 0 from the keyboard)
	const yes = (event: MouseEvent) => {
		if (!confirming) {
			// On its way back from a confirmation not given, it is asked for again
			if (phase === 'reverting') {
				armedAt.current = performance.now()
				setPhase('confirming')
			} else if (phase === 'asking') ask()
			return
		}
		if (event.detail > 1 || performance.now() - armedAt.current < ARMED_AFTER_MS) return
		if (event.detail === 0) onAnsweredByKey?.()
		setFlown(true)
		void startMergeFlight({into: person.id, ids: [candidate.id]})
		onAnswered(candidate.id)
		mergePeople({into: person.id, ids: [candidate.id]}).catch(() => {
			setFlown(false)
			setPhase('asking')
			setRoom(undefined)
			failMergeFlight()
			failed()
		})
	}
	const no = (event: MouseEvent) => {
		if (event.detail === 0) onAnsweredByKey?.()
		onDismiss({id: person.id, candidateId: candidate.id}).catch(failed)
	}
	// The faces are where the focus lands: looking closer is the one thing
	// here that answers nothing, so a key held a moment too long decides nothing
	const facesRef = useRef<HTMLButtonElement>(null)
	useEffect(() => {
		if (takeFocus?.()) facesRef.current?.focus({preventScroll: true})
		// Asked once, as the question is put
	}, [])

	return (
		<section
			ref={sectionRef}
			aria-label={title}
			// Answered yes: the card goes where it stands and its room stays until the faces have landed
			inert={flown || undefined}
			className={cn(
				'@container transition-opacity duration-150 ease-out motion-reduce:transition-none',
				flown && 'opacity-0',
			)}
		>
			<div
				ref={cardRef}
				className='relative flex w-full flex-col gap-3 rounded-[26px] bg-white/[0.04] p-3 ring-1 ring-white/8 ring-inset @min-[620px]:mx-auto @min-[620px]:w-fit @min-[620px]:max-w-full @min-[620px]:flex-row @min-[620px]:items-center @min-[620px]:gap-5 @min-[620px]:pr-5'
			>
				{/* The edges of the questions waiting: a card's bottom, cut off
				    where the card above it ends (they are glass, and one under
				    another would show through it) */}
				{Array.from({length: Math.min(Math.max(waiting, 0), STACK_DEPTH)}, (_, index) => {
					const depth = index + 1
					const inset = `${((1 - STACK_SCALE ** depth) / 2) * 100}%`
					return (
						<span
							key={depth}
							aria-hidden
							className='pointer-events-none absolute bg-white/[0.03] ring-1 ring-white/8 ring-inset'
							style={{
								left: inset,
								right: inset,
								top: `calc(100% - ${RADIUS}px)`,
								height: RADIUS + STACK_STEP * depth,
								borderRadius: `0 0 ${RADIUS - 2 * depth}px ${RADIUS - 2 * depth}px`,
								clipPath: `inset(${RADIUS + STACK_STEP * (depth - 1)}px 0 0 0)`,
								opacity: 1 - 0.35 * index,
							}}
						/>
					)
				})}
				<button
					ref={facesRef}
					type='button'
					onClick={() => navigate(personPath(candidate.id))}
					aria-label={t('photos-people.suggestion-review')}
					title={t('photos-people.suggestion-review')}
					className={cn(
						// Four across the card where it is narrow, each as large as a
						// quarter of it allows; at their own size beside the question.
						// Each a little over the next, the first on top: one person
						// seen four times, not four people in a row. Only a little:
						// the face is in the middle of its circle, and stays whole.
						// No ring cuts one from the next: the shadow each casts on
						// its neighbour is all the edge they need.
						'group/faces flex shrink-0 rounded-[18px] outline-hidden [&>*+*]:-ml-2 @min-[620px]:[&>*+*]:-ml-3',
						'focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-4 focus-visible:ring-offset-transparent',
					)}
				>
					{candidate.faces.slice(0, 4).map((face, index) => (
						<span
							// By place: two of the faces can be in one photo
							key={index}
							{...flightSource(candidate.id)}
							style={{zIndex: 4 - index}}
							className={cn(
								flown && 'invisible',
								'relative block aspect-square min-w-0 flex-1 rounded-full @min-[620px]:w-20 @min-[620px]:flex-none',
								// Give under the pointer together, as a person's own circle does
								'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover/faces:scale-[1.03] motion-safe:group-active/faces:scale-[0.98] motion-safe:group-active/faces:duration-100',
								// The rim, drawn over the photograph
								'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:ring-inset',
							)}
						>
							<PersonAvatar person={{cover: face}} size={96} fluid detail className='size-full shadow-md' />
						</span>
					))}
				</button>
				{/* The question with its answers beside it, beside the faces or under them */}
				<div className='flex min-w-0 flex-1 items-center gap-x-5 @max-[619px]:px-1 @max-[619px]:pb-0.5'>
					<div
						ref={askRef}
						// Out of reach once it has given way: nothing in it is the answer now
						inert={confirming || undefined}
						className={cn('min-w-0 flex-1', room && 'flex-none overflow-clip')}
						style={
							room && {
								width: confirming ? 0 : room.ask,
								marginRight: confirming ? -GAP : 0,
								transition: reduceMotion ? undefined : `width ${GROW}, margin-right ${GROW}`,
							}
						}
					>
						{/* Held at its own width while its room closes, so no line of it
						    is broken anew on the way: it goes as it stood, and first */}
						<div
							style={room && {width: room.ask}}
							className={cn(
								'transition-[opacity,translate] duration-150 ease-out motion-reduce:transition-none',
								confirming ? 'opacity-0 motion-safe:-translate-x-2' : 'delay-100',
							)}
						>
							{/* Said whole for a screen reader; drawn in its parts, the name
							    with the face it goes with. A long name takes a second line
							    before any of it is cut. */}
							<p className='sr-only'>{title}</p>
							<p aria-hidden className='line-clamp-2 text-15 leading-6 font-medium wrap-anywhere text-white/90'>
								{/* Beside their face the words stand off by the same on both
								    sides: the space the sentence has before the name is
								    the face's margin instead, whatever its width in the font */}
								{known ? before.trimEnd() : before}
								{known && (
									<PersonAvatar
										person={known}
										size={22}
										className={cn('-mt-0.5 mr-1.5 inline-block align-middle', before.trim() && 'ml-1.5')}
									/>
								)}
								{person.name}
								{after}
							</p>
							<p className='text-12 leading-5 text-white/45 tabular-nums'>{count}</p>
						</div>
					</div>
					<div className='flex shrink-0 items-center gap-2'>
						<button
							ref={yesRef}
							type='button'
							onClick={yes}
							// A key held down asks, and does not go on to confirm
							onKeyDown={(event) => {
								if (event.repeat && (event.key === 'Enter' || event.key === ' ')) event.preventDefault()
							}}
							// The focus moved on is the confirmation declined
							onBlur={backOut}
							aria-label={confirming ? confirmTitle : undefined}
							style={
								room && {
									width: confirming ? room.grown : room.yes,
									transition: reduceMotion ? undefined : `width ${GROW}, background-color 150ms, scale 150ms`,
								}
							}
							className='relative h-8 min-w-14 overflow-clip rounded-full bg-white/90 px-4 text-13 font-medium text-black outline-hidden transition-[background-color,scale] duration-150 hover:bg-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60 motion-safe:active:scale-[0.97] @max-[619px]:h-9 @max-[619px]:px-5'
						>
							{/* "Yes" stays where it stood, at the end the button grows away
							    from, and goes as the words that take its place come */}
							<span
								style={room && {width: room.yes}}
								className={cn(
									'transition-opacity duration-100 ease-out motion-reduce:transition-none',
									room && 'absolute inset-y-0 right-0 flex items-center justify-center',
									confirming ? 'opacity-0' : room && 'delay-100',
								)}
							>
								{t('photos-people.suggestion-yes')}
							</span>
							{/* The confirmation's words, measured where they wait unseen:
							    they say how far the button has to grow. Asked for, they
							    stand at once where they will be read, at the button's
							    full width from the end that stays put, and the button
							    grows across them: no word moves or is cut on the way.
							    The name gives way where there is not the room at all. */}
							<span
								ref={wordsRef}
								aria-hidden
								style={room && {width: room.grown, paddingInline: room.margin}}
								className={cn(
									'flex items-center whitespace-pre transition-opacity ease-out motion-reduce:transition-none',
									room ? 'absolute inset-y-0 right-0 justify-center' : 'invisible absolute top-0 left-0 w-max',
									confirming ? 'opacity-100 delay-75 duration-200' : 'opacity-0 duration-100',
								)}
							>
								<span className='shrink-0'>{confirmBefore}</span>
								<span className='truncate'>{person.name}</span>
								<span className='shrink-0'>{confirmAfter}</span>
							</span>
						</button>
						<button
							type='button'
							// The second click of a double click is not an answer to the next question
							onClick={(event) => {
								if (event.detail <= 1) no(event)
							}}
							className='h-8 min-w-14 rounded-full bg-white/10 px-4 text-13 font-medium text-white/85 outline-hidden transition-[background-color,scale] duration-150 hover:bg-white/15 focus-visible:ring-2 focus-visible:ring-white/60 motion-safe:active:scale-[0.97] @max-[619px]:h-9 @max-[619px]:px-5'
						>
							{t('photos-people.suggestion-no')}
						</button>
					</div>
				</div>
				{/* Said as it is asked, for whoever cannot see the button change */}
				<span role='status' className='sr-only'>
					{confirming ? confirmTitle : ''}
				</span>
			</div>
		</section>
	)
}
