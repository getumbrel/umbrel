import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import {AnimatePresence, motion, MotionConfig} from 'motion/react'
import {memo, useCallback, useEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbInfoCircle} from 'react-icons/tb'

import {FadeScroller} from '@/components/fade-scroller'
import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '@/components/ui/context-menu'
import {darkTooltipClass} from '@/components/ui/dark-tooltip'
import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {useHidePhotos} from '@/features/photos/components/people/use-hide-photos'
import {useHiddenPeople, type Person} from '@/features/photos/hooks/use-people'
import {useIsMobile} from '@/hooks/use-is-mobile'
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'

// The row's height, which the grid leaves at its top (see TimelineGrid's header)
export const HIDDEN_PEOPLE_HEIGHT = 132
// How long the row stays once nobody is in it: the last face's way out
export const HIDDEN_PEOPLE_LEAVES_MS = 220
// A face, the column it stands in with the gap after it, and the name under
// it. From this many people on, only the faces near what is scrolled to are
// drawn: nothing stops a library hiding everyone in it.
const FACE = 52
const COLUMN = 64
const PITCH = COLUMN + 8
const NAME = 16
// How far a face draws back inside the ring of someone picked: the ring, and the gap it keeps
const RING = 4
const NAME_GAP = 6
const WINDOWED_FROM = 48
const AHEAD = 6
// Quickly away, slowly home
const SETTLE = [0.32, 0.72, 0, 1] as const

// The hidden people, above what is hidden: the people whose photos were all
// moved here, and whose new photos follow them. A quiet row of faces under
// its two words, since a rule that hides photos as they arrive should be seen
// wherever what it hid is; what the rule is, is one line behind the ⓘ after
// them (see About).
//
// A face narrows Hidden to that person's photos, and again gives all of it
// back. The row itself only ever picks: while Hidden is narrowed the way to
// stop hiding their photos is in the bar, with what else is done to the view
// on screen (see StopHidingAction), and it is on each face's menu, a
// right-click or a long press, for ending it without looking first. Either
// asks first (see HidePhotosDialog); then their photos return to the library
// and the face leaves the row.
//
// Drawn once and kept through every grid Hidden puts up (see useStableHost):
// picking a face changes the photos under the row, never the row.
export function HiddenPeople() {
	const {t, i18n} = useTranslation()
	const {person: narrowedTo, setPerson} = usePhotosHidden()
	const {people} = useHiddenPeople()
	const {stopHidingPhotos} = useHidePhotos()
	const narrowed = people.find(({id}) => id === narrowedTo)
	// Someone whose photos have stopped being hidden is nobody to narrow to
	useEffect(() => {
		if (narrowedTo !== undefined && !narrowed) setPerson(undefined)
	}, [narrowedTo, narrowed, setPerson])

	const rowRef = useRef<HTMLDivElement>(null)
	const windowed = people.length >= WINDOWED_FROM
	const [range, setRange] = useState({from: 0, to: WINDOWED_FROM})
	const look = useCallback(() => {
		const row = rowRef.current
		if (!row) return
		// (Scrolled the other way where the row reads right to left)
		const scrolled = Math.abs(row.scrollLeft)
		const from = Math.max(0, Math.floor(scrolled / PITCH) - AHEAD)
		const to = Math.ceil((scrolled + row.clientWidth) / PITCH) + AHEAD
		setRange((was) => (was.from === from && was.to === to ? was : {from, to}))
	}, [])
	useEffect(() => {
		const row = rowRef.current
		if (!row || !windowed) return
		look()
		const observer = new ResizeObserver(look)
		observer.observe(row)
		return () => observer.disconnect()
	}, [windowed, look])
	const from = windowed ? Math.min(range.from, Math.max(0, people.length - 1)) : 0
	const to = windowed ? Math.min(range.to, people.length) : people.length

	const pick = useCallback((id: string) => setPerson(narrowedTo === id ? undefined : id), [narrowedTo, setPerson])
	const stop = useCallback((person: Person) => void stopHidingPhotos(person), [stopHidingPhotos])

	return (
		// With reduced motion nothing slides or grows: what changes fades
		<MotionConfig reducedMotion='user'>
			<section
				aria-label={t('photos-people.hidden-people')}
				className='flex h-full flex-col px-[var(--umbrel-photos-gutter,0px)]'
			>
				{/* (Clear of the sheet's edge on desktop, which the grid runs to: see ListingSurface) */}
				<motion.div
					className='flex h-8 shrink-0 items-center gap-1.5'
					// The last of them gone, its words go with the face (see HIDDEN_PEOPLE_LEAVES_MS)
					initial={false}
					animate={{opacity: people.length > 0 ? 1 : 0}}
					transition={{duration: 0.18, ease: 'easeOut'}}
				>
					<h3 className='text-12 leading-tight font-medium -tracking-2 text-white/45 [text-shadow:0_1px_2px_rgb(0_0_0/0.3)] contrast-more:text-white/80'>
						{t('photos-people.hidden-people')}
					</h3>
					<About />
				</motion.div>
				<FadeScroller
					ref={rowRef}
					direction='x'
					fadeSize={24}
					onScroll={windowed ? look : undefined}
					data-keep-scroll
					// Room about the faces for the shadow under them, which a scroller would clip
					className='umbrel-hide-scrollbar -mx-2 flex shrink-0 overflow-x-auto overflow-y-hidden px-2 py-1.5'
				>
					{/* Each face is put where its place in the row is, so the ones after someone who leaves close
					    ranks by going to their new places: nothing is measured, and wherever the row is moved to
					    (see useStableHost) they are where they were in it. The first face stands on the line the
					    caption and the photos start from, not centred in its column. */}
					<ul
						className='relative shrink-0'
						style={{
							width: Math.max(0, people.length * PITCH - (PITCH - COLUMN)),
							height: FACE + NAME_GAP + NAME,
							marginInlineStart: (FACE - COLUMN) / 2,
						}}
					>
						<AnimatePresence initial={false}>
							{people.slice(from, to).map((person, index) => (
								<Face
									key={person.id}
									person={person}
									// (Towards the start of the line, whichever side that is)
									x={(from + index) * PITCH * (i18n.dir() === 'rtl' ? -1 : 1)}
									state={narrowedTo === undefined ? 'rest' : narrowedTo === person.id ? 'picked' : 'aside'}
									onPick={pick}
									onStop={stop}
								/>
							))}
						</AnimatePresence>
					</ul>
				</FadeScroller>
			</section>
		</MotionConfig>
	)
}

// What being one of the hidden people means, in a line, behind the ⓘ every
// such note in the system is behind: under a pointer that stops on it, at the
// keyboard's focus, and at a tap, which a tooltip alone would not hear.
function About() {
	const {t} = useTranslation()
	const isMobile = useIsMobile()
	const [open, setOpen] = useState(false)
	// A tap toggles it, from how it stood before the tap: by the time the click
	// arrives the tooltip has answered the press by closing and the focus that
	// came with it by opening, and what it would say to the click is to close
	const pressed = useRef({open: false, clicking: false})
	const about = t('photos-people.hidden-people-about')
	return (
		<TooltipPrimitive.Root
			open={open}
			onOpenChange={(next) => {
				if (!pressed.current.clicking) setOpen(next)
			}}
			delayDuration={150}
		>
			<TooltipPrimitive.Trigger asChild>
				<button
					type='button'
					aria-label={about}
					onPointerDown={() => (pressed.current.open = open)}
					onClick={(event) => {
						pressed.current.clicking = true
						queueMicrotask(() => (pressed.current.clicking = false))
						// (The keyboard's click has no press before it)
						setOpen(event.detail === 0 ? !open : !pressed.current.open)
					}}
					// (A finger gets the whole of the label's line in height, and as much across)
					className='relative rounded-full text-white/30 outline-hidden transition-colors after:absolute after:-inset-2 hover:text-white/60 focus-visible:ring-2 focus-visible:ring-white/20 contrast-more:text-white/70'
				>
					<TbInfoCircle className='size-3.5' />
				</button>
			</TooltipPrimitive.Trigger>
			<TooltipPrimitive.Portal>
				<TooltipPrimitive.Content
					// Beside its words where there is a line's room after them. On a
					// phone there is not, and it goes over them (under them are the
					// faces it is about), the width of the page: what it covers of
					// the date and the action beside it, it covers whole.
					side={isMobile ? 'top' : 'right'}
					sideOffset={8}
					collisionPadding={12}
					className={cn(
						darkTooltipClass,
						isMobile ? 'w-[calc(100vw-1.5rem)] py-2.5' : 'max-w-80 py-1.5',
						'z-50 animate-in rounded-12 px-3 text-left whitespace-normal fade-in-0 zoom-in-95 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
					)}
				>
					{about}
				</TooltipPrimitive.Content>
			</TooltipPrimitive.Portal>
		</TooltipPrimitive.Root>
	)
}

// One of the hidden people: their face, and their name if they have
// one. Picked, it wears the selection's ring and the others stand back.
const Face = memo(function Face({
	person,
	x,
	state,
	onPick,
	onStop,
}: {
	person: Person
	// How far along the row their place is
	x: number
	state: 'rest' | 'picked' | 'aside'
	onPick: (id: string) => void
	onStop: (person: Person) => void
}) {
	const {t, i18n} = useTranslation()
	const formattedCount = formatNumberI18n({n: person.count, showDecimals: false, locale: i18n.language})
	const picked = state === 'picked'
	return (
		<motion.li
			className='absolute start-0 top-0'
			style={{width: COLUMN}}
			initial={{x, opacity: 0, scale: 0.8}}
			animate={{x, opacity: 1, scale: 1}}
			// Their photos are back in the library: the face goes after them, and
			// once it has, the ones after it close ranks
			exit={{opacity: 0, scale: 0.8, transition: {duration: 0.2, ease: 'easeOut'}}}
			transition={{x: {duration: 0.36, ease: SETTLE, delay: 0.1}, default: {duration: 0.2, ease: 'easeOut'}}}
		>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<button
						type='button'
						aria-pressed={picked}
						aria-label={[
							person.name ?? t('photos-people.unnamed'),
							t('photos-collections.count', {count: person.count, formattedCount}),
						].join(', ')}
						onClick={() => onPick(person.id)}
						// A long press is for the menu, not the system's callout or a selection
						className='group flex w-full flex-col items-center outline-hidden select-none [-webkit-touch-callout:none]'
					>
						<motion.span
							className='flex w-full flex-col items-center'
							style={{gap: NAME_GAP}}
							initial={false}
							animate={{opacity: state === 'aside' ? 0.4 : 1}}
							whileHover={{opacity: 1}}
							transition={{duration: 0.25, ease: 'easeOut'}}
						>
							<span
								className={cn(
									'relative block rounded-full',
									// Gives under the pointer while pressed, as the faces in People do
									'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-active:scale-[0.96] motion-safe:group-active:duration-100',
									// The keyboard's ring, over whatever the face wears
									'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:transition-shadow after:duration-150 after:ring-inset group-focus-visible:after:ring-[3px] group-focus-visible:after:ring-white/85',
								)}
							>
								{/* Someone picked wears the selection's ring, and it is the face that makes room for it:
								    the ring is drawn where the face's edge was and the face draws back inside it. Nothing
								    reaches past the face's own place, where the row's edge or the window's would cut it. */}
								<motion.span
									// (The rim, drawn over the photograph, goes with it)
									className='relative block rounded-full after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:ring-inset'
									initial={false}
									animate={{scale: picked ? (FACE - 2 * RING) / FACE : 1}}
									transition={{duration: picked ? 0.35 : 0.2, ease: SETTLE}}
								>
									<PersonAvatar person={person} size={FACE} className='shadow-md' />
								</motion.span>
								<motion.span
									aria-hidden
									className='pointer-events-none absolute inset-0 rounded-full border-2 border-brand'
									initial={false}
									animate={picked ? {opacity: 1, scale: 1} : {opacity: 0, scale: 0.92}}
									transition={picked ? {duration: 0.35, ease: SETTLE} : {duration: 0.15, ease: 'easeOut'}}
								/>
							</span>
							<span
								className={cn(
									'block h-4 max-w-full truncate text-12 leading-4 font-medium -tracking-2 transition-colors duration-200 [text-shadow:0_1px_2px_rgb(0_0_0/0.3)]',
									picked ? 'text-white' : 'text-white/60',
								)}
							>
								{person.name}
							</span>
						</motion.span>
					</button>
				</ContextMenuTrigger>
				<ContextMenuContent>
					<ContextMenuItem onSelect={() => onStop(person)}>{t('photos-people.stop-hiding-ellipsis')}</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>
		</motion.li>
	)
})
