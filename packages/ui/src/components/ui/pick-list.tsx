import {Minus, Plus} from 'lucide-react'
import {AnimatePresence, motion, useIsPresent, useReducedMotion} from 'motion/react'
import {
	Children,
	createContext,
	forwardRef,
	useContext,
	useEffect,
	useRef,
	type ComponentPropsWithoutRef,
	type MouseEvent,
	type ReactNode,
	type RefObject,
} from 'react'

import {cn} from '@/lib/utils'

// A set of things a person has picked out: the folders left out of something, the
// apps shared with someone, the machines an agent may use. One card, a row for each
// thing with a way to take it off again, and the way to add another as the card's
// last row. Wherever umbrelOS keeps such a set, it is drawn with these.

// How long a row takes to open and to close
const ROW_OPENS_IN_MS = 200

// What a row needs from its card: whether the card ends in a row to add with, which
// the last thing is ruled off from, and where to say that it has just arrived
const Card = createContext<{endsInAdd: boolean; arrivals?: RefObject<HTMLElement[]>}>({endsInAdd: true})

export function PickList({
	children,
	add,
	note,
	capped = false,
	className,
}: {
	/** A `PickListRow` for each thing in the set */
	children?: ReactNode
	/** The `PickListAdd` that ends the card. Left out, the set can't be added to from here */
	add?: ReactNode
	/** A line said above the rows, such as that the set covers everything */
	note?: ReactNode
	/** Keeps a long set to a few rows that scroll, where the card sits among much else */
	capped?: boolean
	className?: string
}) {
	const ruled = !!add || Children.count(children) > 0
	const reducedMotion = useReducedMotion() ?? false

	// A thing added to a set too long to show whole is scrolled to, once its row has
	// opened: left below the fold, adding would look as if it had done nothing. Only a
	// thing added alone is, so that a set arriving from the device stays at its top.
	const scroller = useRef<HTMLDivElement>(null)
	const arrivals = useRef<HTMLElement[]>([])
	const shown = useRef(false)
	const reveal = useRef<ReturnType<typeof setTimeout>>(undefined)
	useEffect(() => {
		const arrived = [...new Set(arrivals.current)]
		arrivals.current = []
		const first = !shown.current
		shown.current = true
		if (first || !capped || arrived.length !== 1) return
		const row = arrived[0]
		clearTimeout(reveal.current)
		reveal.current = setTimeout(() => {
			const box = scroller.current
			if (!box || !row.isConnected) return
			const top = row.offsetTop
			const bottom = top + row.offsetHeight
			const behavior = reducedMotion ? 'auto' : 'smooth'
			if (bottom > box.scrollTop + box.clientHeight) box.scrollTo({top: bottom - box.clientHeight, behavior})
			else if (top < box.scrollTop) box.scrollTo({top, behavior})
		}, ROW_OPENS_IN_MS + 20)
	})
	useEffect(() => () => clearTimeout(reveal.current), [])

	return (
		<Card.Provider value={{endsInAdd: !!add, arrivals}}>
			<div data-pick-list className={cn('overflow-hidden rounded-12 bg-white/6', className)}>
				{note && (
					<p
						className={cn(
							'px-4 py-3.5 text-13 leading-snug text-white/50 contrast-more:text-white/70',
							ruled && 'border-b border-white/6',
						)}
					>
						{note}
					</p>
				)}
				{/* Four rows and half of the next, so that a longer set shows it goes on */}
				<div ref={scroller} className={cn(capped && 'relative max-h-[220px] overflow-y-auto')}>
					<AnimatePresence initial={false}>{children}</AnimatePresence>
				</div>
				{add}
			</div>
		</Card.Provider>
	)
}

export function PickListRow({
	icon,
	children,
	trailing,
	below,
	onRemove,
	removeLabel,
	removeDisabled,
	dimmed = false,
}: {
	/** The thing's mark, drawn 24px */
	icon?: ReactNode
	/** What the thing is called: a `PickListName`, a `FolderTrail`, or the row's own */
	children: ReactNode
	/** Sits before the remove button, or in its place */
	trailing?: ReactNode
	/** More about the thing, under its row and inside its rule */
	below?: ReactNode
	onRemove?: () => void
	/** Says what the button takes off. Needed with `onRemove` */
	removeLabel?: string
	removeDisabled?: boolean
	/** A thing that can't be reached just now */
	dimmed?: boolean
}) {
	const {endsInAdd, arrivals} = useContext(Card)
	const reducedMotion = useReducedMotion() ?? false
	const present = useIsPresent()
	const ref = useRef<HTMLDivElement>(null)
	useEffect(() => {
		if (ref.current) arrivals?.current.push(ref.current)
	}, [arrivals])

	// Taking a thing off takes its button with it. Focus moves on to the thing that
	// takes its place, or the one before, or the row to add with, and never falls
	// out of the card for the keyboard to find its way back from the top.
	const remove = (event: MouseEvent<HTMLButtonElement>) => {
		const button = event.currentTarget
		if (document.activeElement === button) {
			const card = button.closest('[data-pick-list]')
			// A row still closing is on its way out too, and no place for focus to go
			const buttons = [
				...(card?.querySelectorAll<HTMLElement>('[data-pick-list-row]:not([data-leaving]) [data-pick-list-remove]') ??
					[]),
			]
			const at = buttons.indexOf(button)
			const next = buttons[at + 1] ?? buttons[at - 1] ?? card?.querySelector<HTMLElement>('[data-pick-list-add]')
			next?.focus()
		}
		onRemove?.()
	}

	return (
		<motion.div
			ref={ref}
			data-pick-list-row
			data-leaving={present ? undefined : ''}
			initial={{opacity: 0, height: 0}}
			animate={{opacity: 1, height: 'auto'}}
			exit={{opacity: 0, height: 0}}
			transition={{duration: reducedMotion ? 0 : ROW_OPENS_IN_MS / 1000, ease: [0.22, 1, 0.36, 1]}}
			className='group/pick-row overflow-hidden'
		>
			<div className={cn('border-b border-white/6', !endsInAdd && 'group-last/pick-row:border-b-0')}>
				{/* The remove button's own margin makes up the right edge */}
				<div className={cn('flex min-h-12 items-center gap-3 pl-4', onRemove ? 'pr-2.5' : 'pr-4')}>
					<div
						className={cn(
							'flex min-w-0 flex-1 items-center gap-3 transition-opacity',
							dimmed && 'opacity-50 contrast-more:opacity-100',
						)}
					>
						{icon && <span className='flex size-6 shrink-0 items-center justify-center'>{icon}</span>}
						{children}
					</div>
					{trailing}
					{onRemove && <PickListRemoveButton label={removeLabel ?? ''} disabled={removeDisabled} onClick={remove} />}
				</div>
				{below}
			</div>
		</motion.div>
	)
}

// A thing's name, on one line
export function PickListName({children, title, className}: {children: ReactNode; title?: string; className?: string}) {
	return (
		<span title={title} className={cn('min-w-0 flex-1 truncate text-14 -tracking-2', className)}>
			{children}
		</span>
	)
}

// The small round minus that takes a thing off a set. Quiet until pointed at. While
// it can't be used it is dimmed but keeps its place in the tab order, so that focus
// resting on it through a save isn't dropped.
export function PickListRemoveButton({
	label,
	onClick,
	disabled,
	className,
}: {
	label: string
	onClick: (event: MouseEvent<HTMLButtonElement>) => void
	disabled?: boolean
	className?: string
}) {
	return (
		<button
			type='button'
			data-pick-list-remove
			aria-label={label}
			aria-disabled={disabled || undefined}
			onClick={(event) => {
				if (!disabled) onClick(event)
			}}
			className={cn(
				'group flex size-7 shrink-0 items-center justify-center rounded-full outline-hidden aria-disabled:pointer-events-none aria-disabled:opacity-50',
				className,
			)}
		>
			<span className='flex size-[18px] items-center justify-center rounded-full bg-white/10 text-white/60 transition-colors group-hover:bg-destructive2 group-hover:text-white group-focus-visible:bg-white/25 group-focus-visible:text-white'>
				<Minus className='size-3' strokeWidth={2.5} />
			</span>
		</button>
	)
}

// The card's last row: adds to the set, usually by opening a picker. A plain button,
// so a popover can take it as its trigger. Like the minus, it stays in the tab order
// while it can't be used: a picker that closes during a save hands focus back to it.
export const PickListAdd = forwardRef<HTMLButtonElement, ComponentPropsWithoutRef<'button'>>(
	({children, className, disabled, onClick, ...props}, ref) => (
		<button
			ref={ref}
			type='button'
			data-pick-list-add
			{...props}
			aria-disabled={disabled || undefined}
			onClick={(event) => {
				// A popover this is the trigger of opens through the same click, so not then either
				if (!disabled) onClick?.(event)
			}}
			className={cn(
				'flex h-12 w-full items-center gap-3 px-4 text-left text-14 -tracking-2 text-white/70 outline-hidden transition-colors hover:bg-white/4 hover:text-white focus-visible:bg-white/6 focus-visible:text-white aria-disabled:pointer-events-none aria-disabled:opacity-50',
				className,
			)}
		>
			<span className='flex size-6 shrink-0 items-center justify-center'>
				<Plus className='size-[18px]' strokeWidth={1.75} />
			</span>
			<span className='min-w-0 truncate'>{children}</span>
		</button>
	),
)
PickListAdd.displayName = 'PickListAdd'

// What the set is, and in a line what being in it means
export function PickListHeading({
	title,
	description,
	action,
	className,
}: {
	title: ReactNode
	description?: ReactNode
	/** A control for the whole set, such as a switch that takes in everything */
	action?: ReactNode
	className?: string
}) {
	return (
		<div className={cn('px-1', className)}>
			<div className='flex flex-wrap items-center justify-between gap-x-3 gap-y-2'>
				<h3 className='text-15 leading-tight font-medium -tracking-2'>{title}</h3>
				{action}
			</div>
			{description && <p className='mt-1 text-13 leading-snug text-white/50'>{description}</p>}
		</div>
	)
}
