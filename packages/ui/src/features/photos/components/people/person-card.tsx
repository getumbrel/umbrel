import {Check, MoreHorizontal} from 'lucide-react'
import {Fragment, memo, useEffect, useRef, useState, type PointerEvent} from 'react'
import {useTranslation} from 'react-i18next'

import {
	ContextMenu,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuSeparator,
	ContextMenuTrigger,
} from '@/components/ui/context-menu'
import {CountText} from '@/components/ui/count-text'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {FaceFlick} from '@/features/photos/components/people/face-flick'
import {flightSource, flightTarget} from '@/features/photos/components/people/merge-flight'
import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {PersonName} from '@/features/photos/components/people/person-name'
import {usePersonMenu} from '@/features/photos/components/people/use-person-menu'
import type {Person} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {formatNumberI18n} from '@/utils/number'

// How many px a circle in the grid is expected to cover (see PersonAvatar)
const AVATAR = 180
// How long the pointer stays on someone before it has come to rest there
const REST_MS = 140

// One person in the People grid: their face in a circle, their name beneath
// — edited in place — and how many photos they are in. A click opens their
// photos; while people are being selected (to merge, to hide) it selects
// instead and the circle wears the tiles' own ring and check. Their menu is
// the face's context menu — a right-click, or a long press on touch, as on
// the photo tiles — and where there is a pointer to hover with, a ⋯ button
// that appears with it. Rename waits for the menu to close: while it is open
// a menu takes the focus back from the name field, and a field left is a
// field done, so the edit begins as the menu lets the focus go.
//
// In a merge (see merge-flight) a person is either leaving or receiving.
// Leaving, their face has lifted off as a copy that flies, so the circle
// here is empty and their name goes with it; the card keeps its place until
// the faces have landed. Receiving, their circle is what the faces fly to,
// and each is their face for a beat as it lands.
//
// Someone with no name yet shows more of themselves when looked at: while
// the pointer rests on them, and while a name is being typed under them,
// their circle goes through other photos of them (see FaceFlick), so it is
// known who is being named. Someone named is known already, and stays as
// they are.
//
// Drawn again only when something of its own changes: a grid of a couple of
// hundred people is otherwise all drawn again for each one found.
export const PersonCard = memo(function PersonCard({
	person,
	selecting,
	selected,
	merging,
	onOpen,
	onToggle,
}: {
	person: Person
	selecting: boolean
	selected: boolean
	merging?: 'leaving' | 'receiving'
	// Given the person's id, so one function serves every card
	onOpen: (personId: string) => void
	onToggle: (personId: string) => void
}) {
	const {t, i18n} = useTranslation()
	const isTouchDevice = useIsTouchDevice()
	const [editing, setEditing] = useState(false)
	// The ⋯ menu is only made once the pointer or the focus has come to this
	// card: it cannot be seen or reached before, and a grid scrolled through
	// quickly has no use for one under every face that passes
	const [approached, setApproached] = useState(false)
	const renaming = useRef(false)
	const rename = () => {
		renaming.current = true
	}
	const renameAfterMenu = (event: Event) => {
		if (!renaming.current) return
		renaming.current = false
		// The focus is the field's, not for what opened the menu to have back
		event.preventDefault()
		setEditing(true)
	}
	const formattedCount = formatNumberI18n({n: person.count, showDecimals: false, locale: i18n.language})
	const count = t('photos-collections.count', {count: person.count, formattedCount})
	const leaving = merging === 'leaving'
	// Only a stranger with more than their cover to show
	const looksCloser = !person.name && !person.isHidden && person.count > 1
	// Whether the pointer has come to rest here: one on its way across the
	// grid passes over a face in less time than this, and asks for nothing
	const [rested, setRested] = useState(false)
	const resting = useRef<ReturnType<typeof setTimeout>>(undefined)
	useEffect(() => () => clearTimeout(resting.current), [])
	const arrive = (event: PointerEvent) => {
		if (!approached) setApproached(true)
		// (A finger does not rest over a face: it presses one)
		if (!looksCloser || event.pointerType !== 'mouse') return
		clearTimeout(resting.current)
		resting.current = setTimeout(() => setRested(true), REST_MS)
	}
	const depart = () => {
		clearTimeout(resting.current)
		setRested(false)
	}
	const looking = looksCloser && !leaving && (rested || editing)

	return (
		<div
			className={cn('group relative flex min-w-0 flex-col items-center gap-2', leaving && 'pointer-events-none')}
			inert={leaving || undefined}
			onPointerEnter={approached && !looksCloser ? undefined : arrive}
			onPointerLeave={looksCloser ? depart : undefined}
			onFocus={approached ? undefined : () => setApproached(true)}
		>
			<ContextMenu>
				<ContextMenuTrigger asChild>
					<button
						type='button'
						{...flightTarget(person.id)}
						onClick={() => (selecting ? onToggle : onOpen)(person.id)}
						aria-label={[person.name ?? t('photos-people.unnamed'), count].join(', ')}
						aria-pressed={selecting ? selected : undefined}
						className={cn(
							// A long press is for the menu, not the system's callout or a selection
							'relative block w-full rounded-full outline-hidden select-none [-webkit-touch-callout:none]',
							// Lifts a touch on hover, gives under the pointer while pressed — as the album cards do
							'motion-safe:transition-transform motion-safe:duration-200 motion-safe:ease-out motion-safe:group-hover:scale-[1.03] motion-safe:active:scale-[0.98] motion-safe:active:duration-100',
							// The rim, drawn over the photograph (an inset ring under it would be hidden)
							'after:pointer-events-none after:absolute after:inset-0 after:rounded-full after:ring-1 after:ring-white/12 after:transition-shadow after:duration-150 after:ring-inset focus-visible:after:ring-[3px] focus-visible:after:ring-white/85',
							selected && 'after:ring-[3px] after:ring-brand',
							person.isHidden && 'opacity-50 transition-opacity hover:opacity-100',
							leaving && 'after:hidden',
						)}
					>
						<span {...flightSource(person.id)} className={cn('relative block rounded-full', leaving && 'invisible')}>
							<PersonAvatar person={person} size={AVATAR} fluid className='aspect-square w-full shadow-lg' />
							{/* (Made once they have been come to, as their menu is) */}
							{looksCloser && approached && <FaceFlick person={person} active={looking} size={AVATAR} />}
						</span>
						{/* The tiles' selection mark, centred on the circle's edge where its
						    top-left diagonal meets it, whatever the circle's size (14.64% in
						    from each side is that point), and over the ring that passes
						    under it: beneath the ring, the ring crossed out the check. */}
						{selecting && !leaving && (
							<span
								aria-hidden
								className={cn(
									'absolute top-[14.64%] left-[14.64%] z-10 flex size-[22px] -translate-1/2 items-center justify-center rounded-full shadow-[0_1px_3px_rgb(0_0_0/0.35)] transition-colors duration-150',
									selected ? 'bg-brand text-white' : 'border-[1.5px] border-white/85 bg-black/30',
								)}
							>
								{selected && (
									<Check
										className='size-3.5 motion-safe:animate-in motion-safe:duration-150 motion-safe:zoom-in-50'
										strokeWidth={3}
									/>
								)}
							</span>
						)}
					</button>
				</ContextMenuTrigger>
				<ContextMenuContent onCloseAutoFocus={renameAfterMenu}>
					<PersonMenuItems person={person} onRename={rename} as={ContextMenuItem} divider={ContextMenuSeparator} />
				</ContextMenuContent>
			</ContextMenu>
			<div
				className={cn(
					'flex w-full min-w-0 flex-col items-center transition-opacity duration-200 ease-out motion-reduce:transition-none',
					leaving && 'opacity-0',
				)}
			>
				{person.isHidden ? (
					<span className='block h-6 max-w-full truncate px-1.5 text-13 leading-6 font-medium text-white/60'>
						{person.name ?? t('photos-people.unnamed')}
					</span>
				) : (
					<PersonName
						person={person}
						editing={editing}
						onEditingChange={setEditing}
						className='text-13 leading-6 font-medium'
					/>
				)}
				{/* The count rolls when it changes: after a merge it is what says they are one now */}
				<span className='text-12 text-white/45 tabular-nums'>
					<CountText text={count} number={formattedCount} />
				</span>
			</div>
			{/* The person's menu, where a hover can summon it. Touch has the long
			    press instead: a disc over every face is all a phone's grid would be. */}
			{approached && !selecting && !isTouchDevice && !leaving && (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<button
							type='button'
							aria-label={t('photos-people.options')}
							className='pointer-events-none absolute top-0 right-0 z-10 flex size-7 items-center justify-center rounded-full bg-black/50 text-white/90 opacity-0 outline-hidden backdrop-blur-sm transition-opacity duration-200 group-hover:pointer-events-auto group-hover:opacity-100 hover:bg-black/70 focus-visible:pointer-events-auto focus-visible:opacity-100 focus-visible:ring-2 focus-visible:ring-white/60 data-[state=open]:pointer-events-auto data-[state=open]:opacity-100'
						>
							<MoreHorizontal className='size-4' />
						</button>
					</DropdownMenuTrigger>
					<DropdownMenuContent align='end' onCloseAutoFocus={renameAfterMenu}>
						<PersonMenuItems person={person} onRename={rename} as={DropdownMenuItem} divider={DropdownMenuSeparator} />
					</DropdownMenuContent>
				</DropdownMenu>
			)}
		</div>
	)
})

// What a person's menu holds, worked out when the menu is opened: a menu's
// content is only there while it is open, and what it can do (five kinds of
// change, the selection) is not set up for every face that is merely shown
function PersonMenuItems({
	person,
	onRename,
	as: Item,
	divider: Divider,
}: {
	person: Person
	onRename: () => void
	as: typeof ContextMenuItem | typeof DropdownMenuItem
	divider: typeof ContextMenuSeparator | typeof DropdownMenuSeparator
}) {
	const menu = usePersonMenu(person, {onRename})
	return menu.map((item) => (
		<Fragment key={item.key}>
			{item.divided && <Divider />}
			{/* A name is as long as it is: the menu keeps to a width and the name gives */}
			<Item onSelect={item.onSelect} className='max-w-60'>
				<span className='truncate'>{item.label}</span>
			</Item>
		</Fragment>
	))
}
