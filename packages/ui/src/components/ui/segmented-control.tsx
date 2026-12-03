import {motion, type Transition} from 'motion/react'
import {useCallback, useLayoutEffect, useRef, useState} from 'react'

import {cn} from '@/lib/utils'

type Tab<T extends string> = {id: T; label: string}

type IndicatorBox = {x: number; y: number; width: number; height: number}

/**
 * One persistent "active" pill that slides between the items of a row, measured
 * from the active item. A shared `layoutId` would do the same, but motion keeps
 * every layoutId it has seen in a global map for the life of the page, and a
 * new one per mount (useId) leaks the unmounted controls, and what they hold,
 * on every visit.
 *
 * Moves when the active item changes; follows the row's own layout changes
 * (a resize, a label in another language, items arriving: `layoutKey`) without
 * animating.
 */
export function useSlidingIndicator(activeKey: string | undefined, layoutKey?: string) {
	const containerRef = useRef<HTMLDivElement>(null)
	const items = useRef(new Map<string, HTMLElement>())
	const [box, setBox] = useState<IndicatorBox | null>(null)
	const [moving, setMoving] = useState(false)
	const shownKey = useRef<string | undefined>(undefined)

	const measure = useCallback(() => {
		const element = activeKey === undefined ? undefined : items.current.get(activeKey)
		if (!element) return setBox(null)
		const next = {x: element.offsetLeft, y: element.offsetTop, width: element.offsetWidth, height: element.offsetHeight}
		setBox((box) =>
			box && box.x === next.x && box.y === next.y && box.width === next.width && box.height === next.height
				? box
				: next,
		)
	}, [activeKey])

	// A new active item: slide to it, unless there was none to slide from
	useLayoutEffect(() => {
		setMoving(shownKey.current !== undefined && shownKey.current !== activeKey)
		shownKey.current = activeKey
		measure()
	}, [activeKey, measure])

	// The row's own layout changing: follow it in place
	const firstLayout = useRef(true)
	useLayoutEffect(() => {
		if (firstLayout.current) {
			firstLayout.current = false
			return
		}
		setMoving(false)
		measure()
		// Only the items changing: `measure` also changes with the active item, which slides
	}, [layoutKey])
	// The row and each item: an item can change width while the row keeps its
	// size (a label in another language, a font arriving late, a fixed-width
	// rail that scrolls), which moves the items after it
	useLayoutEffect(() => {
		const container = containerRef.current
		// Without ResizeObserver (test environments) the pill is measured on item changes only
		if (!container || typeof ResizeObserver === 'undefined') return
		const sizeOf = (element: HTMLElement) => `${element.offsetWidth}x${element.offsetHeight}`
		const sizes = new Map<Element, string>()
		const observer = new ResizeObserver((entries) => {
			let changed = false
			for (const {target} of entries) {
				const next = sizeOf(target as HTMLElement)
				if (sizes.get(target) === next) continue
				sizes.set(target, next)
				changed = true
			}
			if (!changed) return
			setMoving(false)
			measure()
		})
		for (const element of [container, ...items.current.values()]) {
			sizes.set(element, sizeOf(element))
			observer.observe(element)
		}
		return () => observer.disconnect()
	}, [measure, layoutKey])

	const itemRef = useCallback(
		(key: string) => (element: HTMLElement | null) => {
			if (element) items.current.set(key, element)
			else items.current.delete(key)
		},
		[],
	)

	return {containerRef, itemRef, box, moving}
}

/** The sliding pill itself, drawn under the row's items (see useSlidingIndicator) */
export function SlidingIndicator({
	box,
	moving,
	transition,
	className,
}: {
	box: IndicatorBox | null
	moving: boolean
	transition: Transition
	className?: string
}) {
	if (!box) return null
	return (
		<motion.span
			aria-hidden
			className={cn('pointer-events-none absolute top-0 left-0', className)}
			initial={false}
			animate={{x: box.x, y: box.y, width: box.width, height: box.height}}
			transition={moving ? transition : {duration: 0}}
		/>
	)
}

// Based on:
// https://buildui.com/recipes/animated-tabs
export function SegmentedControl<T extends string>({
	value,
	onValueChange,
	size = 'default',
	variant = 'default',
	tabs,
	ariaLabel,
	className,
	tabClassName,
}: {
	value?: T
	onValueChange: (value: T) => void
	size?: 'default' | 'lg' | 'sm'
	variant?: 'default' | 'primary' | 'muted-primary'
	tabs: readonly Tab<T>[]
	ariaLabel?: string
	className?: string
	tabClassName?: string
}) {
	const indicator = useSlidingIndicator(value, tabs.map((tab) => `${tab.id}:${tab.label}`).join())

	const justTwo = tabs.length === 2

	return (
		<div
			ref={indicator.containerRef}
			role='group'
			aria-label={ariaLabel}
			className={cn(
				'relative flex shrink-0 gap-0 rounded-full border-[0.5px] border-white/6 bg-white/3',
				size === 'sm' && 'h-[24px] p-1 text-9',
				size === 'default' && 'h-[30px] p-1 text-12',
				size === 'lg' && 'h-[40px] p-[5px] text-12',
				className,
			)}
			onClick={() => {
				if (justTwo && value !== undefined) {
					if (value === tabs[0].id) {
						onValueChange(tabs[1].id)
					} else {
						onValueChange(tabs[0].id)
					}
				}
			}}
		>
			{/* Under the labels, which sit on top of it at z-10 */}
			<SlidingIndicator
				box={indicator.box}
				moving={indicator.moving}
				className={cn(
					'z-10 rounded-full',
					variant === 'default' &&
						'bg-white/10 contrast-more:bg-white/30 contrast-more:ring-1 contrast-more:ring-white contrast-more:ring-inset',
					variant === 'primary' && 'bg-brand',
					variant === 'muted-primary' &&
						'bg-brand/45 shadow-button-highlight-soft-hpx contrast-more:bg-brand/70 contrast-more:ring-1 contrast-more:ring-white contrast-more:ring-inset',
				)}
				transition={
					variant === 'muted-primary'
						? {type: 'tween', ease: 'easeInOut', duration: 0.2}
						: {type: 'spring', bounce: 0.2, duration: 0.4}
				}
			/>
			{tabs.map((tab) => (
				<button
					key={tab.id}
					ref={indicator.itemRef(tab.id)}
					type='button'
					aria-pressed={value === tab.id}
					className={cn(
						'group relative flex-grow rounded-full leading-inter-trimmed outline-hidden transition-[box-shadow,background]',
						value === tab.id && variant === 'primary' && 'focus-visible:ring-2 focus-visible:ring-brand/40',
						value === tab.id && variant === 'muted-primary' && 'focus-visible:ring-2 focus-visible:ring-white/25',
						value !== tab.id && 'focus-visible:ring-2 focus-visible:ring-white/25',
						size === 'sm' && 'px-2',
						size === 'default' && 'px-2.5',
						size === 'lg' && 'px-[14px]',
						tabClassName,
					)}
					disabled={!justTwo ? value === tab.id : undefined}
					onClick={() => onValueChange(tab.id)}
				>
					<span
						className={cn(
							'relative z-10 transition-opacity duration-200',
							size === 'lg' && 'font-medium',
							value !== tab.id &&
								variant !== 'muted-primary' &&
								'opacity-50 group-hover:opacity-80 contrast-more:opacity-85 contrast-more:group-hover:opacity-100',
							value !== tab.id &&
								variant === 'muted-primary' &&
								'opacity-75 group-hover:opacity-90 contrast-more:opacity-90',
						)}
					>
						{tab.label}
					</span>
				</button>
			))}
		</div>
	)
}
