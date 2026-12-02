import {
	AnimatePresence,
	HTMLMotionProps,
	motion,
	MotionValue,
	SpringOptions,
	useSpring,
	useTransform,
} from 'motion/react'
import {useRef, useState} from 'react'
import {Link, LinkProps} from 'react-router-dom'

import {darkTooltipClass} from '@/components/ui/dark-tooltip'
import {NotificationBadge} from '@/components/ui/notification-badge'
import {cn} from '@/lib/utils'
import {useWindowStore, type WindowId} from '@/modules/window-manager/store'

type HTMLDivProps = HTMLMotionProps<'div'>
type DockItemProps = {
	notificationCount?: number
	label?: string
	bg?: string
	/** Open, for an item that isn't a window (Machines, Live Usage) */
	open?: boolean
	/** The windows this item opens: it shows as open while one of them is asked for */
	windows?: readonly WindowId[]
	mouseX: MotionValue<number>
	to?: LinkProps['to']
	iconSize: number
	iconSizeZoomed: number
	className?: string
	style?: React.CSSProperties
	onClick?: (e: React.MouseEvent) => void
	/** Warms what the item opens, the moment it's pressed */
	onPress?: () => void
} & HTMLDivProps

export function DockItem({
	bg,
	label,
	mouseX,
	notificationCount,
	open: openProp,
	windows,
	className,
	style,
	to,
	onClick,
	onPress,
	iconSize,
	iconSizeZoomed,
	...props
}: DockItemProps) {
	// The bounce says "launching": it plays on the press itself, not once the
	// window's route has rendered, and only when launching from Home (switching
	// between windows is acknowledged by the pill moving)
	const [bouncing, setBouncing] = useState(false)
	// Subscribed here rather than passed down, so a window being asked for
	// re-renders only the items it concerns: the pill moves in the click's own frame
	const windowOpen = useWindowStore((state) => !!windows && state.target !== null && windows.includes(state.target))
	const open = openProp || windowOpen
	const [hovered, setHovered] = useState(false)
	const ref = useRef<HTMLDivElement>(null)

	// The icon's box, measured only when the pointer has moved. The transform
	// also runs on every render, and a render can land in the click that opens or
	// closes a window, right after the motion has changed the page: reading
	// layout there would force a style recalc into that frame.
	const bounds = useRef<{x: number; width: number; forX: number} | null>(null)
	const distance = useTransform(mouseX, (val) => {
		// Away from the dock, nothing to measure against
		if (!Number.isFinite(val)) return Infinity
		if (!bounds.current || bounds.current.forX !== val) {
			const rect = ref.current?.getBoundingClientRect() ?? {x: 0, width: 0}
			bounds.current = {x: rect.x, width: rect.width, forX: val}
		}
		return val - bounds.current.x - bounds.current.width / 2
	})

	const springOptions: SpringOptions = {
		mass: 0.1,
		stiffness: 150,
		damping: 10,
	}

	// The icon is laid out at its magnified size rather than scaled up with a
	// transform: Safari rasterizes a scaled icon at its resting size and stretches
	// that bitmap, so magnified icons came out soft. Only the badge still scales.
	const widthSync = useTransform(distance, [-150, 0, 150], [iconSize, iconSizeZoomed, iconSize])
	const width = useSpring(widthSync, springOptions)

	const scaleSync = useTransform(distance, [-150, 0, 150], [1, iconSizeZoomed / iconSize, 1])
	const badgeScale = useSpring(scaleSync, springOptions)

	return (
		<motion.div
			ref={ref}
			// Lift the hovered item so its label clears the neighbouring icon glows
			className={cn('relative aspect-square', hovered && 'z-10')}
			style={{width}}
			// Pointer type check so a tap on touch doesn't leave a label stuck open
			onPointerEnter={(e) => e.pointerType === 'mouse' && setHovered(true)}
			onPointerLeave={() => setHovered(false)}
			onPointerDown={(e) => {
				if (e.button !== 0 || !to) return
				// The window grows out of the icon that was pressed
				if (ref.current) claimSource(ref.current.getBoundingClientRect())
				if (!open && useWindowStore.getState().target === null) setBouncing(true)
				onPress?.()
			}}
		>
			<AnimatePresence>
				{label && hovered && (
					<motion.div
						initial={{opacity: 0, y: 4}}
						animate={{opacity: 1, y: 0}}
						exit={{opacity: 0, y: 4}}
						transition={{duration: 0.15, ease: 'easeOut'}}
						// Anchored off the dock baseline rather than the icon's top edge, so the
						// label holds still while the icon breathes under the magnification spring
						style={{x: '-50%', bottom: iconSizeZoomed + 7}}
						className={cn(darkTooltipClass, 'pointer-events-none absolute left-1/2')}
					>
						{label}
					</motion.div>
				)}
			</AnimatePresence>
			{/* icon glow */}
			<div
				className='absolute hidden h-full w-full bg-cover opacity-30 md:block'
				style={{
					backgroundImage: `url(${bg})`,
					filter: 'blur(16px)',
					transform: 'translateY(4px)',
				}}
			/>
			{/* icon */}
			<motion.div
				className={cn(
					// Pressed in while held, so the press is answered in the frame it happens
					'relative bg-cover transition-[filter,scale] duration-150 ease-out active:scale-[0.92] has-[:focus-visible]:brightness-125',
					// CSS bounce (see index.css) instead of a motion variant: a JS-driven
					// bounce stutters while the window's content mounts on the main thread
					bouncing && 'umbrel-dock-bounce',
					className,
				)}
				onAnimationEnd={(e) => {
					if (e.animationName === 'umbrel-dock-bounce') setBouncing(false)
				}}
				style={{
					width,
					height: width,
					backgroundImage: bg
						? `url(${bg})`
						: // TODO: use a better default
							`linear-gradient(to bottom right, white, black)`,
					...style,
				}}
				{...props}
			>
				<Link
					to={to || '/'}
					aria-label={label}
					className='absolute inset-0 outline-hidden'
					// Keyboard focus shows the label too, with the icon's brightening as the focus mark
					onFocus={(e) => e.currentTarget.matches(':focus-visible') && setHovered(true)}
					onBlur={() => setHovered(false)}
					onClick={(e) => {
						// From the keyboard: no point was pressed, so the window comes from the dock
						if (e.detail === 0) useWindowStore.getState().setSource(null)
						if (onClick) {
							onClick(e)
						}
					}}
				/>
				{!!notificationCount && (
					// Grows with the icon from its top-right corner, as it did when the
					// whole icon was scaled
					<motion.div className='absolute top-0 right-0 origin-top-right' style={{scale: badgeScale}}>
						<NotificationBadge count={notificationCount} />
					</motion.div>
				)}
			</motion.div>
			{open && <OpenPill />}
		</motion.div>
	)
}

// How long a press stays the origin of the window it asks for. Long enough for
// the click that follows it; any later open (a shortcut, Cmd+K, Back) didn't
// come from this icon and grows from the dock's centre instead
const SOURCE_LIFETIME_MS = 500

function claimSource(rect: DOMRect) {
	const {setSource} = useWindowStore.getState()
	setSource(rect)
	setTimeout(() => {
		if (useWindowStore.getState().source === rect) setSource(null)
	}, SOURCE_LIFETIME_MS)
}

// Follows the window that was asked for straight away, from the dock, the
// keyboard or anywhere else, rather than waiting for its route to render
function OpenPill() {
	return (
		<div className='absolute -bottom-[7px] left-1/2 h-[2px] w-[10px] -translate-x-1/2 animate-in rounded-full bg-white duration-150 fade-in' />
	)
}
