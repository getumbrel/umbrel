import {UserRound} from 'lucide-react'
import {motion, MotionConfig} from 'motion/react'
import {useMemo, useState, type CSSProperties} from 'react'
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
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'
import {useBreakpoint} from '@/utils/tw'

// "Merge these people?", asked with the people in it: everyone who is joining
// in a chain of faces, each tucked under the next, and the last of them under
// the larger face of the one who remains. What cannot be undone is shown
// before it is done: who goes, and into whom. Mounted once by Photos; asked
// through confirmMerge.
export function MergeDialog() {
	const question = useMergeQuestion()
	// Kept while the dialog closes: what it asked is what fades away
	const [shown, setShown] = useState(question)
	if (question && question !== shown) setShown(question)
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
			<MergePicture into={into} joining={joining} />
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

// How much of a face the next one covers: enough to make a chain of them,
// and little enough that the face, in the middle of its circle, stays whole
const OVERLAP = 0.24
// How many circles of those joining a dialog has room for at a size a face
// can be told at: a phone's is not much over half a desktop's
const PLACES = {wide: 7, narrow: 5}
// How large a face is drawn, and how much larger the one who remains: with
// one or two joining there is room to show them large, and reason to (is
// that really the same person?)
const FEW = {most: 2, face: 64, into: 1.5}
const MANY = {face: 52, into: 1.6}
// Over the size at which a face is drawn from a chip's small picture (see PersonAvatar)
const FROM_GRID = 96
// Circles move as one would be handed along: quickly away, slowly home
const SETTLE = [0.32, 0.72, 0, 1] as const
// ... and two trading places take a little longer over it: they cross
const TRADE = {duration: 0.5, ease: SETTLE}

// The merge, drawn. A number first when there are more joining than fit, then
// their faces from the least of them to the one who matters most, each over
// the last, and over them all the one who remains. The faces are sized to the
// dialog's width (a phone's is half a desktop's), never the other way round.
function MergePicture({into, joining}: {into: MergeParty; joining: readonly MergeParty[]}) {
	const {i18n} = useTranslation()
	const narrow = useBreakpoint() === 'sm'
	const {faces, more} = facesShown(joining.length, narrow ? PLACES.narrow : PLACES.wide)
	const places = faces + (more > 0 ? 1 : 0)
	const {face, into: larger} = places <= FEW.most ? FEW : MANY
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
								person={person}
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

// Someone's face in the picture, the same circle wherever in it they are:
// it moves, and grows or shrinks, when their place changes
function Face({person, className, ...props}: {person: MergeParty} & React.ComponentProps<typeof motion.span>) {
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
			{person.cover ? (
				// Asked for at the grid's size whatever its own: the grid's picture
				// of them is already here, and a face about to be merged for good
				// should not arrive after the question
				<PersonAvatar person={{cover: person.cover}} size={FROM_GRID} fluid className='size-full' />
			) : (
				<span className='flex size-full items-center justify-center rounded-full bg-neutral-700 text-white/50'>
					<UserRound className='size-1/2' strokeWidth={1.5} />
				</span>
			)}
		</motion.span>
	)
}
