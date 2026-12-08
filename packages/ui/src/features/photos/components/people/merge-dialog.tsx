import {UserRound} from 'lucide-react'
import {AnimatePresence, motion, MotionConfig} from 'motion/react'
import {useEffect, useMemo, useState, type CSSProperties} from 'react'
import {useTranslation} from 'react-i18next'

import {ChevronDown} from '@/components/chevron-down'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {
	answerMerge,
	facesShown,
	namesToKeep,
	orderParties,
	useMergeQuestion,
	type MergeParty,
	type MergeQuestion,
} from '@/features/photos/components/people/merge-confirm'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {usePersonFaces, type PersonFace} from '@/features/photos/components/people/person-faces'
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'
import {useBreakpoint} from '@/utils/tw'

// "Merge these people?", asked with the people in it: everyone who is joining,
// then the larger face of the one who remains. What cannot be undone is shown
// before it is done: who goes, and into whom.
//
// Whether two people are one is told from more than a cover each, so while
// there is room (one, two or three joining) each of those joining is shown
// several times over, in photos taken far apart, side by side in a capsule
// that holds them as one person: are all of these the one they are about to
// become? With more joining than that there is a circle each, in a chain of
// faces each tucked under the next. Mounted once by Photos; asked through
// confirmMerge.
export function MergeDialog() {
	const question = useMergeQuestion()
	// Kept while the dialog closes: what it asked is what fades away
	const [shown, setShown] = useState(question)
	if (question && question !== shown) setShown(question)
	// Photos closed with the question still open: it is answered no, not left
	// to be asked again of whoever opens Photos next
	useEffect(() => () => answerMerge(null, null), [])
	return (
		<AlertDialog open={question !== null} onOpenChange={(open) => !open && question && answerMerge(question, null)}>
			<AlertDialogContent
				// Asked as what can't be undone is asked everywhere: the dialog opens
				// on Cancel, so one Enter too many merges nobody. Placed here and
				// not by the button's own autofocus, which takes focus before the
				// dialog has noted where to return it.
				onOpenAutoFocus={(event) => {
					event.preventDefault()
					const dialog = event.currentTarget
					if (dialog instanceof HTMLElement) dialog.querySelector<HTMLElement>('[data-merge-cancel]')?.focus()
				}}
				// Its keys are its own: asked over a photo (a name typed in the
				// viewer's panel), an arrow between its buttons is not a step to the next photo
				onKeyDown={(event) => event.stopPropagation()}
			>
				{shown && <Question key={questionKey(shown)} question={shown} />}
			</AlertDialogContent>
		</AlertDialog>
	)
}

// Each question starts from its own answer: nothing chosen in the last one
// carries into the next
const keys = new WeakMap<MergeQuestion, number>()
let asked = 0
function questionKey(question: MergeQuestion) {
	if (!keys.has(question)) keys.set(question, ++asked)
	return keys.get(question)
}

function Question({question}: {question: MergeQuestion}) {
	const {t, i18n} = useTranslation()
	const ordered = useMemo(() => orderParties(question.people), [question.people])
	// Where they go by more than one name, which name is kept is the user's to
	// say: a merge keeps one and the others are gone. Then there is not one
	// merge to confirm but one for each name, and Merge is a menu of them.
	const names = useMemo(() => (question.into ? [] : namesToKeep(question.people)), [question])
	const choice = names.length > 1
	// Who the picture shows remaining: whoever the menu is on while it is open
	// (what each merge would do is seen before it is chosen), the one chosen
	// once one is, and otherwise who it would be left to itself
	const [considered, setConsidered] = useState<string>()
	const [chosen, setChosen] = useState<string>()
	const intoId = chosen ?? considered ?? question.into ?? ordered[0]?.id
	const into = ordered.find((person) => person.id === intoId) ?? ordered[0]
	if (!into) return null
	const joining = ordered.filter((person) => person !== into)
	const format = (n: number) => formatNumberI18n({n, showDecimals: false, locale: i18n.language})
	const name = into.name?.trim()
	const merge = (id: string) => {
		setChosen(id)
		answerMerge(question, id)
	}

	return (
		<>
			<MergePicture into={into} joining={joining} trading={choice} />
			<AlertDialogHeader>
				<AlertDialogTitle>
					{/* Into someone with a name, the ones counted are those who join them.
					    With the name still to choose, the question is about them all. */}
					{name && !choice
						? joining.length === 1
							? t('photos-people.merge-confirm-title-named-single', {name})
							: t('photos-people.merge-confirm-title-named', {
									count: joining.length,
									formattedCount: format(joining.length),
									name,
								})
						: t('photos-people.merge-confirm-title', {
								count: ordered.length,
								formattedCount: format(ordered.length),
							})}
				</AlertDialogTitle>
				<AlertDialogDescription>{t('photos-people.merge-confirm-message')}</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				{choice ? (
					<DropdownMenu onOpenChange={(open) => !open && setConsidered(undefined)}>
						<DropdownMenuTrigger asChild>
							<AlertDialogAction variant='primary'>
								{t('photos-people.merge')}
								<ChevronDown />
							</AlertDialogAction>
						</DropdownMenuTrigger>
						{/* As wide as the button at least: on a phone that is the dialog's width */}
						<DropdownMenuContent
							align='end'
							className='z-[60] max-w-[min(20rem,calc(100vw-40px))] min-w-(--radix-dropdown-menu-trigger-width) p-1'
						>
							{names.map((kept) => (
								<DropdownMenuItem key={kept.id} onFocus={() => setConsidered(kept.id)} onSelect={() => merge(kept.id)}>
									<span className='truncate'>{t('photos-people.merge-into', {name: kept.name})}</span>
								</DropdownMenuItem>
							))}
						</DropdownMenuContent>
					</DropdownMenu>
				) : (
					<AlertDialogAction variant='primary' onClick={() => merge(into.id)}>
						{t('photos-people.merge')}
					</AlertDialogAction>
				)}
				<AlertDialogAction variant='default' data-merge-cancel onClick={() => answerMerge(question, null)}>
					{t('cancel')}
				</AlertDialogAction>
			</AlertDialogFooter>
		</>
	)
}

// Circles move as one would be handed along: quickly away, slowly home
const SETTLE = [0.32, 0.72, 0, 1] as const
// ... and two trading places take a little longer over it: they cross
const TRADE = {duration: 0.5, ease: SETTLE}
// Over the size at which a face is drawn from a chip's small picture (see PersonAvatar)
const FROM_GRID = 96

// The merge, drawn: those joining, then the one who remains, larger. The
// faces are sized to the dialog's width (a phone's is half a desktop's),
// never the other way round.
function MergePicture({
	into,
	joining,
	trading,
}: {
	into: MergeParty
	joining: readonly MergeParty[]
	// Who remains is still being chosen: any of them may yet be one of those joining
	trading: boolean
}) {
	const narrow = useBreakpoint() === 'sm'
	return joining.length <= (narrow ? SEVERALLY.most.narrow : SEVERALLY.most.wide) ? (
		<Severally into={into} joining={joining} narrow={narrow} trading={trading} />
	) : (
		<Chain into={into} joining={joining} narrow={narrow} />
	)
}

// While few are joining, how each of them is seen: this many of their faces
// (their cover and others) where there are one, two or three of them. A
// phone's dialog is not much over half a desktop's: it has room for fewer of
// each, and for two people seen that way, not three, at a size a face can be
// told at.
const SEVERALLY = {
	most: {wide: 3, narrow: 2},
	seen: {wide: [5, 3, 2], narrow: [4, 2]},
	// How large a face is drawn, and how much larger the one who remains
	face: [60, 52, 48],
	into: [1.5, 1.6, 1.7],
	// Of a face's width: how far each of one person's faces sits over the
	// next, the room a capsule leaves around them, and the room between one
	// person and the next
	over: 0.22,
	around: 0.08,
	between: 0.2,
}

// How many of their faces someone joining is given room for: no more than
// they have photos, which the list of people has already said
const seenOf = (person: MergeParty, most: number) => Math.max(1, Math.min(most, person.count ?? 1))
// How wide that is, in faces: someone seen once is a circle like any other
const roomOf = (seen: number) => (seen === 1 ? 1 : seen - (seen - 1) * SEVERALLY.over + 2 * SEVERALLY.around)

// One, two or three joining: each a capsule of their faces, then the one who
// remains. Where the name to keep is being chosen (see the menu of names),
// who remains changes, and the picture is drawn again for them: the one
// fades and the other comes in as the first did, those joining toward the
// one they join. (The room is kept between the two, so nothing under it moves.)
function Severally({
	into,
	joining,
	narrow,
	trading,
}: {
	into: MergeParty
	joining: readonly MergeParty[]
	narrow: boolean
	trading: boolean
}) {
	const {i18n} = useTranslation()
	const step = Math.max(0, joining.length - 1)
	const most = (narrow ? SEVERALLY.seen.narrow : SEVERALLY.seen.wide)[step]
	const larger = SEVERALLY.into[step]
	// Drawn tail first, so that whoever matters most is next to the one who remains
	const shown = [...joining].reverse()
	const across =
		shown.reduce((room, person) => room + roomOf(seenOf(person, most)), 0) + SEVERALLY.between * shown.length + larger
	const away = i18n.dir() === 'rtl' ? 1 : -1

	return (
		<div aria-hidden className='@container w-full shrink-0'>
			{/* With reduced motion nothing slides or grows: it fades in where it belongs */}
			<MotionConfig reducedMotion='user'>
				<div
					className='min-h-[calc(var(--face)*var(--larger))] pt-1'
					style={
						{
							'--face': `min(${SEVERALLY.face[step]}px, calc(100cqw / ${across.toFixed(3)}))`,
							'--over': SEVERALLY.over,
							'--around': SEVERALLY.around,
							'--between': SEVERALLY.between,
							'--larger': larger,
						} as CSSProperties
					}
				>
					<AnimatePresence mode='wait'>
						<motion.div
							// Another who remains is another picture
							key={into.id}
							// The dialog growing by a line moves the picture, which is not the picture changing
							layoutRoot
							className='flex items-center justify-center gap-[calc(var(--face)*var(--between))]'
							exit={{opacity: 0, transition: {duration: 0.12, ease: 'easeOut'}}}
						>
							{[...shown, into].map((person, index) => {
								const remains = person === into
								// A place's distance from the one who remains: 1 beside them
								const distance = shown.length - index
								return (
									<Party
										key={person.id}
										person={person}
										remains={remains}
										seen={remains ? 1 : seenOf(person, most)}
										// (Their other faces are asked for before a trade wants them)
										expected={trading && seenOf(person, most) > 1}
										{...(remains
											? {
													initial: {opacity: 0, scale: 0.94},
													animate: {opacity: 1, scale: 1},
													transition: {duration: 0.45, ease: SETTLE, layout: TRADE},
												}
											: {
													initial: {opacity: 0, x: away * (12 + 8 * distance)},
													animate: {opacity: 1, x: 0},
													transition: {duration: 0.5, ease: SETTLE, delay: 0.05 + 0.04 * distance, layout: TRADE},
												})}
									/>
								)
							})}
						</motion.div>
					</AnimatePresence>
				</div>
			</MotionConfig>
		</div>
	)
}

// Someone in the picture. Joining, their cover and as many more of their
// faces as there is room for, the cover over the next and that over the one
// after: one person seen several times, not several people in a row. The
// room is theirs from the first frame (how many photos they are in is
// known), and the faces come into it as they are found. Remaining, their
// cover alone and larger: they are who they were.
function Party({
	person,
	remains,
	seen,
	expected,
	...props
}: {person: MergeParty; remains: boolean; seen: number; expected: boolean} & React.ComponentProps<typeof motion.span>) {
	const more = usePersonFaces(person, {enabled: seen > 1 || expected})
	// Fewer were found than there was room for (photos of them in Hidden, say): the room closes
	const others = more ? more.slice(0, seen - 1) : Array.from<undefined>({length: seen - 1})
	const several = others.length > 0
	return (
		<motion.span
			layout
			className={cn(
				'relative flex shrink-0 items-center rounded-full',
				several && 'bg-white/[0.07] p-[calc(var(--face)*var(--around))] ring-1 ring-white/[0.09] ring-inset',
			)}
			// (Said here, where a layout animation can keep it round)
			style={{borderRadius: 9999}}
			{...props}
		>
			<Face
				cover={person.cover}
				unknown={!person.cover}
				className={remains ? 'size-[calc(var(--face)*var(--larger))]' : 'size-(--face)'}
				style={{zIndex: seen}}
			/>
			<AnimatePresence initial={false} mode='popLayout'>
				{others.map((face, index) => (
					<Face
						// By place: what is found takes the room that was kept for it
						key={index}
						cover={face}
						className='-ms-[calc(var(--face)*var(--over))] size-(--face)'
						style={{zIndex: seen - 1 - index}}
						initial={{opacity: 0, scale: 0.8}}
						animate={{opacity: 1, scale: 1}}
						exit={{opacity: 0, scale: 0.8}}
						transition={{duration: 0.3, ease: SETTLE, layout: TRADE}}
					/>
				))}
			</AnimatePresence>
		</motion.span>
	)
}

// How much of a face the next one covers: enough to make a chain of them,
// and little enough that the face, in the middle of its circle, stays whole
const OVERLAP = 0.24
// How many circles of those joining a dialog has room for at a size a face
// can be told at: a phone's is not much over half a desktop's
const PLACES = {wide: 7, narrow: 5}
// How large a face is drawn, and how much larger the one who remains
const MANY = {face: 52, into: 1.6}

// More joining than can each be seen several times: a number first when
// there are more than fit, then their faces from the least of them to the
// one who matters most, each over the last, and over them all the one who
// remains.
function Chain({into, joining, narrow}: {into: MergeParty; joining: readonly MergeParty[]; narrow: boolean}) {
	const {i18n} = useTranslation()
	const {faces, more} = facesShown(joining.length, narrow ? PLACES.narrow : PLACES.wide)
	const places = faces + (more > 0 ? 1 : 0)
	const {face, into: larger} = MANY
	// Across, the chain is the one who remains and a face less its overlap for every place before them
	const across = larger + (1 - OVERLAP) * places
	// Drawn tail first, so that whoever matters most is next to the one who remains
	const shown = joining.slice(0, faces).reverse()
	const away = i18n.dir() === 'rtl' ? 1 : -1
	// A place's distance from the one who remains: 1 beside them
	const arrive = (distance: number) => ({
		initial: {opacity: 0, x: away * (10 + 7 * distance)},
		animate: {opacity: 1, x: 0},
		transition: {duration: 0.5, ease: SETTLE, delay: 0.05 + 0.03 * distance, layout: TRADE},
	})

	return (
		<div aria-hidden className='@container w-full shrink-0'>
			{/* With reduced motion nothing slides, grows or trades places: it fades in where it belongs */}
			<MotionConfig reducedMotion='user'>
				<motion.div
					// The dialog growing by a line moves the picture, which is not the picture changing
					layoutRoot
					className='flex items-center justify-center pt-1'
					style={{'--face': `min(${face}px, calc(100cqw / ${across}))`, '--overlap': OVERLAP} as CSSProperties}
				>
					{more > 0 && (
						<motion.span
							key='more'
							layout
							{...arrive(places)}
							// The number sits in what shows of its circle: the next face covers the rest
							className='flex size-(--face) shrink-0 items-center justify-center rounded-full bg-white/10 pe-[calc(var(--face)*var(--overlap))] text-[calc(var(--face)*0.28)] font-medium -tracking-2 text-white/75 tabular-nums'
						>
							+{countShort(more, i18n.language)}
						</motion.span>
					)}
					{/* One list, the one who remains last in it: when who that is
				    changes (see the menu of names), two of these trade places
				    and are seen to */}
					{[...shown, into].map((person, index) => {
						const remains = person === into
						return (
							<Face
								key={person.id}
								cover={person.cover}
								unknown={!person.cover}
								style={{zIndex: index + 1, ['--larger' as string]: larger}}
								className={cn(
									remains ? 'size-[calc(var(--face)*var(--larger))]' : 'size-(--face)',
									(more > 0 || index > 0) && '-ms-[calc(var(--face)*var(--overlap))]',
								)}
								{...(remains
									? {
											initial: {opacity: 0, scale: 0.94},
											animate: {opacity: 1, scale: 1},
											transition: {duration: 0.45, ease: SETTLE, layout: TRADE},
										}
									: arrive(shown.length - index))}
							/>
						)
					})}
				</motion.div>
			</MotionConfig>
		</div>
	)
}

// Past a thousand a count is rounded: it has a circle to fit in
function countShort(count: number, locale: string) {
	return count < 1000
		? formatNumberI18n({n: count, showDecimals: false, locale})
		: new Intl.NumberFormat(locale, {notation: 'compact', maximumFractionDigits: 1}).format(count)
}

// A face in the picture, the same circle wherever in it it is: it moves, and
// grows or shrinks, when its place changes. Until it is known whose it will
// be, the room kept for it.
function Face({
	cover,
	unknown = false,
	className,
	...props
}: {cover?: PersonFace; unknown?: boolean} & React.ComponentProps<typeof motion.span>) {
	return (
		<motion.span
			layout
			className={cn(
				'relative block shrink-0 rounded-full shadow-md',
				// The rim, drawn over the photograph
				'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:ring-inset',
				className,
			)}
			{...props}
		>
			{cover ? (
				// Asked for at the grid's size whatever its own: the grid's picture
				// of them is already here, and a face about to be merged for good
				// should not arrive after the question
				<PersonAvatar person={{cover}} size={FROM_GRID} fluid className='size-full' />
			) : unknown ? (
				<span className='flex size-full items-center justify-center rounded-full bg-neutral-700 text-white/50'>
					<UserRound className='size-1/2' strokeWidth={1.5} />
				</span>
			) : (
				<span className='block size-full rounded-full bg-white/8' />
			)}
		</motion.span>
	)
}
