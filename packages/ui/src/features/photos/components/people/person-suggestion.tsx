import {useEffect, useRef, useState, type MouseEvent} from 'react'
import {useTranslation} from 'react-i18next'
import {useNavigate} from 'react-router-dom'

import {toast} from '@/components/ui/toast'
import {failMergeFlight, flightSource, startMergeFlight} from '@/features/photos/components/people/merge-flight'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {useConfirmMerge} from '@/features/photos/components/people/use-confirm-merge'
import {personPath} from '@/features/photos/constants'
import {usePeopleActions, type Person, type PersonSuggestion} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'

// Stands in for the name while the question is put together: the sentence
// is cut at it, so the person can stand in it as their face and their name
// wherever a language puts them
const NAME = '\u0001'

// "Is this also Anna?", at the head of the People grid: the clearest faces
// of someone unnamed whom recognition takes for Anna seen at another age or
// from another side, and two answers. The faces are what is being asked
// about, so they are the size a face is told by, side by side and none
// behind another, and Anna stands in the question with her own face: the
// two can be compared without leaving the card. Recognition only ever asks
// — siblings look alike, and two people made one can't be told apart again —
// so yes is the user's merge, asked once more like every merge, and no is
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
	known,
	onDismiss,
	onAnswered,
	onAnsweredByKey,
	takeFocus,
}: {
	suggestion: PersonSuggestion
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
	const confirmMerge = useConfirmMerge()
	const {person, candidate} = suggestion
	const title = t('photos-people.suggestion-title', {name: person.name})
	const [before, after] = t('photos-people.suggestion-title', {name: NAME}).split(NAME)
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

	// (A click's `detail` is its place in a run of clicks; 0 from the keyboard)
	const yes = async (event: MouseEvent) => {
		const byKey = event.detail === 0
		if (!(await confirmMerge(2, person))) return
		if (byKey) onAnsweredByKey?.()
		setFlown(true)
		void startMergeFlight({into: person.id, ids: [candidate.id]})
		onAnswered(candidate.id)
		mergePeople({into: person.id, ids: [candidate.id]}).catch(() => {
			setFlown(false)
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
			aria-label={title}
			// Answered yes: the card goes where it stands and its room stays until the faces have landed
			inert={flown || undefined}
			className={cn(
				'@container transition-opacity duration-150 ease-out motion-reduce:transition-none',
				flown && 'opacity-0',
			)}
		>
			<div className='flex w-full flex-col gap-3 rounded-[26px] bg-white/[0.04] p-3 ring-1 ring-white/8 ring-inset @min-[620px]:mx-auto @min-[620px]:w-fit @min-[620px]:max-w-full @min-[620px]:flex-row @min-[620px]:items-center @min-[620px]:gap-5 @min-[620px]:pr-5'>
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
							<PersonAvatar person={{cover: face}} size={96} fluid className='size-full shadow-md' />
						</span>
					))}
				</button>
				{/* The question with its answers beside it, beside the faces or under them */}
				<div className='flex min-w-0 flex-1 items-center gap-x-5 @max-[619px]:px-1 @max-[619px]:pb-0.5'>
					<div className='min-w-0 flex-1'>
						{/* Said whole for a screen reader; drawn in its parts, the name
						    with the face it goes with. A long name takes a second line
						    before any of it is cut. */}
						<p className='sr-only'>{title}</p>
						<p aria-hidden className='line-clamp-2 text-15 leading-6 font-medium wrap-anywhere text-white/90'>
							{before}
							{known && <PersonAvatar person={known} size={22} className='-mt-0.5 mr-1.5 inline-block align-middle' />}
							{person.name}
							{after}
						</p>
						<p className='text-12 leading-5 text-white/45 tabular-nums'>{count}</p>
					</div>
					<div className='flex shrink-0 items-center gap-2'>
						<button
							type='button'
							onClick={yes}
							className='h-8 min-w-14 rounded-full bg-white/90 px-4 text-13 font-medium text-black outline-hidden transition-[background-color,scale] duration-150 hover:bg-white focus-visible:ring-2 focus-visible:ring-white/60 focus-visible:ring-offset-2 focus-visible:ring-offset-black/60 motion-safe:active:scale-[0.97] @max-[619px]:h-9 @max-[619px]:px-5'
						>
							{t('photos-people.suggestion-yes')}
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
			</div>
		</section>
	)
}
