import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import type {ReactNode} from 'react'

import {cn} from '@/lib/utils'

// Strong ease-out: quick to answer, long to settle
const EASE_OUT = [0.23, 1, 0.32, 1] as const

// Room made, and given back, for something that comes and goes above a list:
// its height opens from nothing as it fades in, so what is below is moved
// aside instead of knocked down a row, and closes the same way. What is
// already there when this mounts stands without ceremony: only a change
// while someone is looking is worth showing.
//
// The child is the thing itself, or nothing. Its spacing belongs inside it,
// as padding: the box clips while it moves, and a margin would fall outside.
// With reduced motion the room is made at once and only the fade is left.
export function Reveal({
	children,
	className,
	// Opens at its full height and only fades in: for what is opened by hand
	// and scrolled to, where a height still growing has nowhere to be scrolled to
	openAtOnce = false,
}: {
	children: ReactNode
	className?: string
	openAtOnce?: boolean
}) {
	const reduceMotion = useReducedMotion() ?? false
	const closed = reduceMotion ? {opacity: 0} : {height: 0, opacity: 0}
	return (
		<AnimatePresence initial={false}>
			{children ? (
				<motion.div
					key='revealed'
					className={cn('overflow-clip', className)}
					initial={openAtOnce ? {opacity: 0} : closed}
					animate={{
						height: 'auto',
						opacity: 1,
						transition: {
							height: {duration: 0.32, ease: EASE_OUT},
							// Seen once there is room to be seen in
							opacity: {duration: 0.24, ease: 'easeOut', delay: openAtOnce || reduceMotion ? 0 : 0.06},
						},
					}}
					exit={{
						...closed,
						transition: {
							height: {duration: 0.26, ease: EASE_OUT},
							opacity: {duration: 0.14, ease: 'easeOut'},
						},
					}}
				>
					{children}
				</motion.div>
			) : null}
		</AnimatePresence>
	)
}
