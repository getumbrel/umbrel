import {createContext, useContext, useEffect, useLayoutEffect, useRef} from 'react'

import {cn} from '@/lib/utils'
import {tw} from '@/utils/tw'

// What rests in the lane above the dock is one family: Home's Search and each
// island's pill. They stand side by side, so they are made of the same glass,
// stand the same height (lane.ts), set their words in the same type and keep
// their round glyph the same distance in. Only what each one says differs.
//
// The glass is the system's dark material, the one menus and the dock's
// labels are made of.
export const lanePillSurfaceClass = tw`umbrel-material transition-[background-color] duration-300`
// How a pill answers the pointer
export const lanePillPressClass = tw`hover:bg-white/10 active:scale-[0.97] active:bg-white/5 motion-reduce:active:scale-100`
export const lanePillTypeClass = tw`text-13 font-medium -tracking-2 text-white`
// The space either side of a pill's contents. The glyph leading it is 20px in
// a 40px pill, so it sits 10px in from the left as it does from the top and
// bottom: the pill's round end and the glyph share a centre. Half a pixel of
// each inset is the glass's hairline border.
export const LANE_PILL_INSET = {left: 9.5, right: 11.5}
// How an island's pill tells the island the width it needs (bare-island.tsx)
export const IslandPillWidthContext = createContext<((width: number) => void) | undefined>(undefined)

// An island at rest: a round glyph (usually a ring of progress), what is going
// on, and how far along it is. Every island's pill is this one, so that they
// can't drift apart, from each other or from Search.
export function IslandPill({
	glyph,
	label,
	detail,
	trailing,
}: {
	// 20px and round: a progress ring, a spinner, an icon
	glyph: React.ReactNode
	label: React.ReactNode
	// A few characters of progress: a percentage, a count, the time left
	detail?: React.ReactNode
	// Something other than text at the far end (the player's equalizer)
	trailing?: React.ReactNode
}) {
	const reportWidth = useContext(IslandPillWidthContext)
	const rootRef = useRef<HTMLDivElement>(null)
	const labelRef = useRef<HTMLSpanElement>(null)
	const sizerRef = useRef<HTMLSpanElement>(null)

	// The width at which the label is shown whole: the pill as it is laid out
	// now, with the label's box swapped for the room its words need. A label
	// that is cut short can't say how long it is (its box ends where the
	// ellipsis does), so an unseen copy of the words, free to be as wide as
	// they are, stands beside it to be measured. Widths as laid out, to the
	// fraction of a pixel (a label a tenth of a pixel short is cut), so the
	// scale an island arrives at doesn't count, and whatever width the pill
	// happens to have doesn't either.
	const measure = () => {
		const [root, labelBox, sizer] = [rootRef.current, labelRef.current, sizerRef.current]
		if (!root || !labelBox || !sizer || !reportWidth) return
		const width = (element: HTMLElement) => parseFloat(getComputedStyle(element).width) || 0
		// The island's glass has a hairline border around all of this
		const island = root.closest<HTMLElement>('[data-island]')
		const glass = island && getComputedStyle(island)
		const border = glass ? (parseFloat(glass.borderLeftWidth) || 0) + (parseFloat(glass.borderRightWidth) || 0) : 0
		reportWidth(width(root) - width(labelBox) + width(sizer) + border)
	}
	// After every render: a new label or detail is a new width
	useLayoutEffect(measure)
	// And once the typeface has loaded, if this came up before it. By then the
	// pill may be gone: its refs are empty, and nothing is reported.
	const measureRef = useRef(measure)
	measureRef.current = measure
	useEffect(() => {
		document.fonts?.ready.then(() => measureRef.current())
	}, [])

	return (
		<div
			ref={rootRef}
			className={cn('relative flex size-full items-center gap-2', lanePillTypeClass)}
			style={{paddingLeft: LANE_PILL_INSET.left, paddingRight: LANE_PILL_INSET.right}}
		>
			<span className='flex size-5 shrink-0 items-center justify-center'>{glyph}</span>
			<span ref={labelRef} className='min-w-0 flex-1 truncate'>
				{label}
			</span>
			<span
				ref={sizerRef}
				aria-hidden
				className='pointer-events-none invisible absolute top-0 left-0 whitespace-nowrap'
			>
				{label}
			</span>
			{detail !== undefined && detail !== null && detail !== false && detail !== '' && (
				<span className='shrink-0 whitespace-nowrap text-white/60 tabular-nums'>{detail}</span>
			)}
			{trailing}
		</div>
	)
}
