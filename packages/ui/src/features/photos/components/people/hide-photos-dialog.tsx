import {motion, MotionConfig} from 'motion/react'
import {useEffect, useState} from 'react'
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
import {CountText} from '@/components/ui/count-text'
import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {
	answerHidePhotos,
	useHidePhotosQuestion,
	type HidePhotosQuestion,
} from '@/features/photos/components/people/hide-photos-confirm'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {Reveal} from '@/features/photos/components/people/reveal'
import {trpcReact} from '@/trpc/trpc'
import {formatNumberI18n} from '@/utils/number'

// "Hide all photos of Anna?", asked of her face: who it is about is seen
// before what it says is read. Under the words, how much it moves. And the
// same the other way, when her photos are to stop being hidden. Mounted once
// by Photos; asked through confirmHidePhotos.
export function HidePhotosDialog() {
	const question = useHidePhotosQuestion()
	// Kept while the dialog closes: what it asked is what fades away
	const [shown, setShown] = useState(question)
	if (question && question !== shown) setShown(question)
	return (
		<AlertDialog
			open={question !== null}
			onOpenChange={(open) => !open && question && answerHidePhotos(question, false)}
		>
			<AlertDialogContent>{shown && <Question key={questionKey(shown)} question={shown} />}</AlertDialogContent>
		</AlertDialog>
	)
}

// Each question is asked afresh: a count read for the last is not this one's
const keys = new WeakMap<HidePhotosQuestion, number>()
let asked = 0
function questionKey(question: HidePhotosQuestion) {
	if (!keys.has(question)) keys.set(question, ++asked)
	return keys.get(question)
}

// The face a question is asked of, in px: large enough to know them by
const FACE = 72
// The pictures of them already in the browser, so the face is there with the
// question: the grid's on the People page, the small one of Hidden's row
// (see PersonAvatar, which goes by the size asked for)
const FROM_GRID = 96
const FROM_ROW = 52
// Set down, as a thing handed over is: quickly away, slowly home
const SETTLE = [0.32, 0.72, 0, 1] as const

function Question({question}: {question: HidePhotosQuestion}) {
	const {t, i18n} = useTranslation()
	const {lock} = usePhotosHidden()
	const {person, hide} = question
	const name = person.name?.trim()
	// How many it moves is what the person's card already said, so the number
	// is there from the first frame; the server's own count then corrects it,
	// and says what stays in Hidden for someone else in it
	const counted = trpcReact.photos.people.countPhotos.useQuery(
		{ids: [person.id], hidden: hide},
		{staleTime: 0, gcTime: 0, retry: false},
	)
	const count = counted.data?.count ?? person.count
	const kept = counted.data?.kept ?? 0
	const format = (n: number) => formatNumberI18n({n, showDecimals: false, locale: i18n.language})
	// The server has locked Hidden since it was opened here: nothing in it is anyone's to ask about
	const lockedOut = counted.error?.data?.code === 'FORBIDDEN'
	useEffect(() => {
		if (!lockedOut) return
		answerHidePhotos(question, false)
		lock()
	}, [lockedOut, question, lock])

	return (
		<>
			{/* With reduced motion the face is simply there */}
			<MotionConfig reducedMotion='user'>
				<motion.span
					aria-hidden
					className='relative -mb-1 block shrink-0 self-center rounded-full shadow-md after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:ring-inset'
					style={{width: FACE, height: FACE}}
					initial={{opacity: 0, scale: 0.94}}
					animate={{opacity: 1, scale: 1}}
					transition={{duration: 0.45, ease: SETTLE}}
				>
					<PersonAvatar person={person} size={hide ? FROM_GRID : FROM_ROW} fluid className='size-full' />
				</motion.span>
			</MotionConfig>
			<AlertDialogHeader>
				<AlertDialogTitle>
					{hide
						? name
							? t('photos-people.hide-photos-title-named', {name})
							: t('photos-people.hide-photos-title')
						: name
							? t('photos-people.stop-hiding-title-named', {name})
							: t('photos-people.stop-hiding-title')}
				</AlertDialogTitle>
				{/* Broken where the lines come out even: a last word alone on its line reads as an afterthought */}
				<AlertDialogDescription className='text-balance'>
					{/* What happens to the photos there are, then to the ones to come. Stopping brings back every
					    hidden photo of them, the ones hidden by hand among them: Hidden doesn't remember which
					    those were, so the question says so. */}
					{(hide
						? [
								t('photos-people.hide-photos-message'),
								name
									? t('photos-people.hide-photos-message-new-named', {name})
									: t('photos-people.hide-photos-message-new'),
							]
						: [
								t('photos-people.stop-hiding-message'),
								name
									? t('photos-people.stop-hiding-message-new-named', {name})
									: t('photos-people.stop-hiding-message-new'),
							]
					).join(' ')}
				</AlertDialogDescription>
			</AlertDialogHeader>
			<div className='flex shrink-0 flex-col items-center'>
				<span className='flex h-7 items-center rounded-full bg-white/6 px-3 text-12 font-medium -tracking-2 text-white/70'>
					<CountText
						text={t('photos-collections.count', {count, formattedCount: format(count)})}
						number={format(count)}
					/>
				</span>
				{/* Rarely there, and known a moment after the question is up: room is made for it */}
				<Reveal>
					{kept > 0 && (
						<p className='max-w-xs pt-2.5 text-center text-12 leading-tight -tracking-2 text-balance text-white/45'>
							{t('photos-people.stop-hiding-kept', {count: kept, formattedCount: format(kept)})}
						</p>
					)}
				</Reveal>
			</div>
			<AlertDialogFooter>
				<AlertDialogAction variant='primary' onClick={() => answerHidePhotos(question, true)}>
					{hide ? t('photos-people.hide-photos') : t('photos-people.stop-hiding')}
				</AlertDialogAction>
				<AlertDialogAction variant='default' onClick={() => answerHidePhotos(question, false)}>
					{t('cancel')}
				</AlertDialogAction>
			</AlertDialogFooter>
		</>
	)
}
