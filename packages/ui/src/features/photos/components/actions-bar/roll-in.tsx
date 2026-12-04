import {useState, type ReactNode} from 'react'

import {cn} from '@/lib/utils'

// Something in the bar that is there only some of the time. It makes its room
// rather than taking it: its width opens from nothing as it fades in, and
// closes after it, so what stands beside it is moved over and never jumps.
// Closed, it swallows one gap of the row it stands in (on the side given, and
// as wide as `gap` says the row's is), or its neighbours would stand a double
// gap apart around nothing. Two of them side by side, one open as the other
// closes, turn one control into another in the same place.
//
// A track that grows from 0fr to 1fr is as wide as what is in it at every
// step, with nothing measured, and without motion wanted it is simply there
// or not. What is in it has room about it inside the clip: a focus ring's at
// the sides, and above and below what the bar itself leaves its pills for
// their shadows.
export function RollIn({
	open,
	swallow = 'end',
	gap = 2,
	className,
	children,
}: {
	open: boolean
	swallow?: 'start' | 'end'
	gap?: 1 | 2
	className?: string
	children: ReactNode
}) {
	return (
		<div
			className={cn(
				'grid min-w-0 transition-[grid-template-columns,opacity,margin] duration-[250ms] ease-[cubic-bezier(0.215,0.61,0.355,1)] motion-reduce:transition-none',
				open ? 'grid-cols-[1fr] opacity-100' : 'grid-cols-[0fr] opacity-0',
				!open && SWALLOWS[swallow][gap],
				className,
			)}
			inert={!open || undefined}
		>
			<div className='-mx-[3px] -my-1.5 min-w-0 overflow-hidden px-[3px] py-1.5'>{children}</div>
		</div>
	)
}

const SWALLOWS = {
	start: {1: '-ms-1', 2: '-ms-2'},
	end: {1: '-me-1', 2: '-me-2'},
} as const

// The last value there was: what is shown of something on its way out
export function useKept<T>(value: T | undefined) {
	const [kept, setKept] = useState(value)
	if (value !== undefined && value !== kept) setKept(value)
	return value ?? kept
}
