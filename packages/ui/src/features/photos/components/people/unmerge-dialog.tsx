import {motion, useReducedMotion} from 'motion/react'
import {useEffect, useState, type CSSProperties} from 'react'
import {useTranslation} from 'react-i18next'

import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {FACES_KEPT, usePersonFaces, type PersonFace} from '@/features/photos/components/people/person-faces'
import {
	answerUnmerge,
	useUnmergeQuestion,
	type UnmergeQuestion,
} from '@/features/photos/components/people/unmerge-confirm'
import type {Person} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'

// "Unmerge Anna?", asked of her faces: several of them from photos far apart,
// coming apart from one another as the question opens, which is what it
// offers to do. They are also what it is decided by: whether more than one
// person is among them is seen before a word is read. Mounted once by Photos;
// asked through confirmUnmerge.
export function UnmergeDialog() {
	const question = useUnmergeQuestion()
	// Kept while the dialog closes: what it asked is what fades away
	const [shown, setShown] = useState(question)
	if (question && question !== shown) setShown(question)
	// Photos closed with the question still open: it is answered no, not left
	// to be asked again of whoever opens Photos next
	useEffect(() => () => answerUnmerge(null, false), [])
	return (
		<AlertDialog open={question !== null} onOpenChange={(open) => !open && question && answerUnmerge(question, false)}>
			<AlertDialogContent
				// As MergeDialog: opened on Cancel, so one Enter too many takes nobody apart
				onOpenAutoFocus={(event) => {
					event.preventDefault()
					const dialog = event.currentTarget
					if (dialog instanceof HTMLElement) dialog.querySelector<HTMLElement>('[data-unmerge-cancel]')?.focus()
				}}
				// (And its keys are its own: asked over a photo, an arrow is not a step to the next)
				onKeyDown={(event) => event.stopPropagation()}
				// Asked from a menu that has since closed: left to itself the focus
				// would be nowhere. It goes back to whoever was asked about, if
				// they are still there to go back to.
				onCloseAutoFocus={(event) => {
					if (!shown) return
					const card = document.querySelector<HTMLElement>(`[data-merge-target="${CSS.escape(shown.person.id)}"]`)
					if (!card) return
					event.preventDefault()
					card.focus({preventScroll: true})
				}}
			>
				{shown && <Question key={shown.person.id} question={shown} />}
			</AlertDialogContent>
		</AlertDialog>
	)
}

function Question({question}: {question: UnmergeQuestion}) {
	const {t} = useTranslation()
	const {person} = question
	const name = person.name?.trim()
	return (
		<>
			<Apart person={person} />
			<AlertDialogHeader>
				<AlertDialogTitle>
					{name ? t('photos-people.unmerge-title-named', {name}) : t('photos-people.unmerge-title')}
				</AlertDialogTitle>
				{/* A last word alone on its line reads as an afterthought */}
				<AlertDialogDescription className='text-pretty'>
					{/* What happens to them, what comes of it, and when it is the thing to do */}
					{name ? t('photos-people.unmerge-message-named', {name}) : t('photos-people.unmerge-message')}
				</AlertDialogDescription>
			</AlertDialogHeader>
			<AlertDialogFooter>
				<AlertDialogAction variant='primary' onClick={() => answerUnmerge(question, true)}>
					{t('photos-people.unmerge')}
				</AlertDialogAction>
				<AlertDialogAction variant='default' data-unmerge-cancel onClick={() => answerUnmerge(question, false)}>
					{t('cancel')}
				</AlertDialogAction>
			</AlertDialogFooter>
		</>
	)
}

// How many of their faces are shown, their cover in the middle of them
const FACES = Math.min(5, FACES_KEPT + 1)
// A face's size in px where there is the room, and the room between two of
// them as a share of that
const FACE = 60
const BETWEEN = 0.14
// How much of its neighbour each face starts over: where they stood as one person
const TOGETHER = 0.3
// Over the size at which a face is drawn from a chip's small picture (see PersonAvatar)
const FROM_GRID = 96
// Let go of, as a thing held together is: quickly away, slowly home
const SETTLE = [0.32, 0.72, 0, 1] as const

// Their faces in a row, the cover in the middle. They begin drawn together,
// each over the next as one person seen several times is drawn (see
// MergeDialog), and come apart to stand each on its own. The room is theirs
// from the first frame (how many photos they are in is known); the faces
// come into it as they are found.
function Apart({person}: {person: Person}) {
	const more = usePersonFaces(person)
	// With reduced motion nothing moves: the faces are there, apart, and fade in
	const still = useReducedMotion() ?? false
	const others: (PersonFace | undefined)[] = more
		? more.slice(0, FACES - 1)
		: Array.from({length: Math.max(0, Math.min(FACES, person.count) - 1)})
	// The cover in the middle, the others to either side of it in turn
	const before = others.filter((_, index) => index % 2 === 1).reverse()
	const after = others.filter((_, index) => index % 2 === 0)
	const row = [...before, person.cover, ...after]
	const middle = before.length
	const across = row.length + BETWEEN * (row.length - 1)

	return (
		<div aria-hidden className='@container w-full shrink-0'>
			<div
				className='flex items-center justify-center gap-[calc(var(--face)*var(--between))] pt-1'
				style={
					{
						'--face': `min(${FACE}px, calc(100cqw / ${across.toFixed(3)}))`,
						'--between': BETWEEN,
					} as CSSProperties
				}
			>
				{row.map((face, index) => {
					// How many places from the middle, and to which side
					const from = index - middle
					return (
						<motion.span
							key={index - middle}
							className={cn(
								'relative block size-(--face) shrink-0 rounded-full shadow-md',
								// The rim, drawn over the photograph
								'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:ring-inset',
							)}
							style={{zIndex: row.length - Math.abs(from)}}
							// From over its neighbour, toward the middle, out to its own place
							initial={
								still
									? {opacity: 0}
									: {opacity: from === 0 ? 0 : 0.6, x: `${-from * (TOGETHER + BETWEEN) * 100}%`, scale: 0.96}
							}
							animate={{opacity: 1, x: 0, scale: 1}}
							transition={{duration: 0.7, ease: SETTLE, delay: 0.12, opacity: {duration: 0.3}}}
						>
							{face ? (
								<PersonAvatar person={{cover: face}} size={FROM_GRID} fluid className='size-full' />
							) : (
								<span className='block size-full rounded-full bg-white/8' />
							)}
						</motion.span>
					)
				})}
			</div>
		</div>
	)
}
