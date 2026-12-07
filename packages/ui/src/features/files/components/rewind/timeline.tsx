import {
	animate,
	AnimatePresence,
	motion,
	useMotionValue,
	useMotionValueEvent,
	useReducedMotion,
	useSpring,
	useTransform,
} from 'motion/react'
import type {MotionValue} from 'motion/react'
import {memo, useEffect, useMemo, useRef, useState} from 'react'

import {getSnapshotShortTitle, getTimelineMarks} from '@/features/files/components/rewind/snapshot-date-label'
import type {RewindBackup} from '@/features/files/hooks/use-rewind'
import {formatFilesystemDate} from '@/features/files/utils/format-filesystem-date'
import {useContainerSize} from '@/hooks/use-container-size'
import {cn} from '@/lib/utils'
import {t} from '@/utils/i18n'
import type {SupportedLanguageCode} from '@/utils/language'

// The furthest one step is drawn. A long history on a narrow screen draws them
// as close as it takes for all of it to be there.
const MAX_STEP = 26
const EDGE = 14
// The least air between two labels, and how far the date bubble keeps from the ruler's ends
const LABEL_GAP = 10
const BUBBLE_REACH = 62
// The lens under the pointer, the way the Dock has one: marks within its reach
// rise to meet the pointer and part to make room. How far it reaches, and the
// furthest it moves a mark aside.
const LENS_REACH = 30
const LENS_PART = 4
// How a mark settles once the pointer has passed: softly, so a pointer gliding
// along the ruler draws a wake behind it
const WAKE = {stiffness: 2000, damping: 90}

// How much of the lens a point of the ruler is under: all of it beneath the pointer
function lensAt(x: number, pointer: number) {
	const away = (x - pointer) / LENS_REACH
	return Math.abs(away) < 3 ? Math.exp(-away * away) : 0
}

// How far the lens moves that point aside: not at all beneath the pointer, the
// most a little way off, and always less than would let two marks trade places
function partedBy(x: number, pointer: number) {
	return LENS_PART * 2.33 * ((x - pointer) / LENS_REACH) * lensAt(x, pointer)
}

function layoutMarks(marks: {gap: number}[], width: number) {
	if (!marks.length || width <= 0) return {xs: [] as number[], width: 0}
	// A day's gap is a step and a half, a month's two and a half
	const units = marks.map((mark, index) => (index === 0 ? 0 : mark.gap === 3 ? 2.5 : mark.gap === 2 ? 1.6 : 1))
	const total = units.reduce<number>((sum, unit) => sum + unit, 0)
	const step = total ? Math.min(MAX_STEP, Math.max(0, width - EDGE * 2) / total) : 0
	const xs: number[] = []
	let x = EDGE
	for (const unit of units) {
		x += unit * step
		xs.push(x)
	}
	return {xs, width: x + EDGE}
}

// Where position p (a backup's index, or a point between two) falls along the ruler
function xAt(xs: number[], p: number) {
	if (!xs.length) return 0
	const clamped = Math.min(xs.length - 1, Math.max(0, p))
	const lower = Math.floor(clamped)
	const upper = Math.min(xs.length - 1, lower + 1)
	return xs[lower] + (xs[upper] - xs[lower]) * (clamped - lower)
}

// The reverse: the position under a point of the ruler
function positionAt(xs: number[], x: number) {
	if (xs.length < 2) return 0
	if (x <= xs[0]) return 0
	for (let index = 1; index < xs.length; index++) {
		if (x <= xs[index]) return index - 1 + (x - xs[index - 1]) / (xs[index] - xs[index - 1])
	}
	return xs.length - 1
}

// How wide a label is drawn, measured rather than guessed: labels are words
// in one language and numerals in the next
let ruler: CanvasRenderingContext2D | null | undefined
function textWidth(text: string, font: string) {
	if (ruler === undefined)
		ruler = typeof document === 'undefined' ? null : document.createElement('canvas').getContext('2d')
	if (!ruler) return text.length * 6.2
	ruler.font = font
	return ruler.measureText(text).width
}

type Label = {index: number; text: string; x: number; half: number; stands: boolean}
const collide = (a: Label, b: Label) => Math.abs(a.x - b.x) < a.half + b.half + LABEL_GAP

export function RewindTimeline({
	backups,
	position,
	selectedIndex,
	lang,
	disabled,
	onSelect,
	onScrub,
	onScrubEnd,
}: {
	backups: RewindBackup[]
	// The playhead: a backup's index, or anywhere between two while it travels
	position: MotionValue<number>
	selectedIndex: number
	lang: SupportedLanguageCode
	disabled?: boolean
	onSelect: (index: number) => void
	// The playhead is being dragged: it follows the pointer
	onScrub: (position: number) => void
	onScrubEnd: () => void
}) {
	const containerRef = useRef<HTMLDivElement>(null)
	const {width: available} = useContainerSize(containerRef)
	const marks = useMemo(() => getTimelineMarks(backups, lang), [backups, lang])
	const {xs, width} = useMemo(() => layoutMarks(marks, available), [marks, available])
	const [hovered, setHovered] = useState<number | null>(null)
	const [scrubbing, setScrubbing] = useState(false)
	const drag = useRef<{x: number; moved: boolean; touch: boolean; over: number} | null>(null)
	const still = !!useReducedMotion()

	// The lens: where the pointer is along the ruler, the position under it, and
	// how present the lens is. It is there for a pointer looking around, and gone
	// while the playhead is dragged.
	const pointer = useMotionValue(0)
	const pointed = useTransform(() => positionAt(xs, pointer.get()))
	const lens = useSpring(0, {stiffness: 900, damping: 60})
	const lensTo = useRef(0)
	const setLens = (to: 0 | 1) => {
		if (lensTo.current === to) return
		lensTo.current = to
		if (still) lens.jump(to)
		else lens.set(to)
	}

	// A ruler shorter than its room sits in the middle of it
	const offset = Math.max(0, (available - width) / 2)
	// The playhead parts with the mark it stands on
	const playheadX = useTransform(() => {
		const x = xAt(xs, position.get())
		return still ? x : x + lens.get() * partedBy(x, pointer.get())
	})

	// The label the playhead belongs under: the day or month its backup is part of
	const activeLabel = useMemo(() => {
		for (let index = Math.min(selectedIndex, marks.length - 1); index >= 0; index--) {
			if (marks[index]?.label) return index
		}
		return -1
	}, [marks, selectedIndex])

	// Labels that would run into a weightier neighbour give way
	const labels = useMemo(() => {
		const style = containerRef.current ? getComputedStyle(containerRef.current) : null
		const font = `11px ${style?.fontFamily ?? 'sans-serif'}`
		const standing: Label[] = []
		return marks
			.filter((mark) => mark.label && xs[mark.index] !== undefined)
			.sort((a, b) => b.weight - a.weight || b.index - a.index)
			.map((mark) => {
				const label = {index: mark.index, text: mark.label!, x: xs[mark.index], half: 0, stands: false}
				label.half = textWidth(label.text, font) / 2
				label.stands = !standing.some((other) => collide(other, label))
				if (label.stands) standing.push(label)
				return label
			})
			.sort((a, b) => a.index - b.index)
	}, [marks, xs])

	// Where the playhead rests is always said: its own label takes the place of
	// the neighbours it would run into, except Now. Not while it is dragged: the
	// bubble says the date then, and labels would trade places all the way.
	const resting = scrubbing ? undefined : labels.find((label) => label.index === activeLabel && !label.stands)
	const inItsWay = resting ? labels.filter((label) => label.stands && collide(label, resting)) : []
	const restingStands = !!resting && !inItsWay.some((label) => backups[label.index]?.id === 'current')
	const isShown = (label: Label) =>
		label === resting ? restingStands : label.stands && !(restingStands && inItsWay.includes(label))

	const localX = (clientX: number) => {
		const rect = containerRef.current?.getBoundingClientRect()
		return clientX - (rect?.left ?? 0) - offset
	}
	const nearest = (clientX: number) => Math.round(positionAt(xs, localX(clientX)))

	// The date bubble: under the pointer while it looks around, and riding the
	// playhead while that is dragged
	const shown = scrubbing ? selectedIndex : hovered
	const bubble = shown !== null && backups[shown] && (scrubbing || shown !== selectedIndex) ? backups[shown] : null
	const hasBubble = !!bubble
	const bubbleX = useMotionValue(0)
	const reach = (x: number) => Math.min(Math.max(x, BUBBLE_REACH), Math.max(BUBBLE_REACH, width - BUBBLE_REACH))
	useMotionValueEvent(playheadX, 'change', (x) => {
		if (scrubbing) bubbleX.set(reach(x))
	})
	const wasShown = useRef(false)
	useEffect(() => {
		const appearing = hasBubble && !wasShown.current
		wasShown.current = hasBubble
		if (scrubbing) return bubbleX.set(reach(playheadX.get()))
		if (hovered === null || xs[hovered] === undefined) return
		const to = reach(xs[hovered])
		// It appears where it is wanted, and from then on glides from mark to mark
		if (appearing) return bubbleX.set(to)
		const controls = animate(bubbleX, to, {duration: 0.14, ease: [0.22, 1, 0.36, 1]})
		return () => controls.stop()
	}, [hasBubble, hovered, scrubbing, xs, width])

	const endDrag = (cancelled: boolean) => {
		const dragged = drag.current?.moved
		drag.current = null
		setScrubbing(false)
		if (dragged || cancelled) onScrubEnd()
	}

	return (
		<div
			ref={containerRef}
			role='slider'
			tabIndex={disabled ? -1 : 0}
			aria-label={t('rewind')}
			aria-valuemin={0}
			aria-valuemax={Math.max(0, backups.length - 1)}
			aria-valuenow={selectedIndex}
			aria-valuetext={
				backups[selectedIndex]?.id === 'current'
					? t('rewind.now')
					: formatFilesystemDate(backups[selectedIndex]?.time, lang)
			}
			aria-disabled={disabled}
			className={cn(
				'relative h-[58px] w-full touch-none rounded-xl outline-hidden select-none focus-visible:ring-2 focus-visible:ring-white/30',
				disabled ? 'pointer-events-none opacity-40' : 'cursor-pointer',
				'transition-opacity duration-200',
			)}
			onPointerDown={(event) => {
				if (event.button !== 0 || xs.length < 2) return
				event.currentTarget.setPointerCapture(event.pointerId)
				const over = nearest(event.clientX)
				drag.current = {x: event.clientX, moved: false, touch: event.pointerType !== 'mouse', over}
				setHovered(null)
				onSelect(over)
			}}
			onPointerMove={(event) => {
				const held = drag.current
				if (!held) {
					if (event.pointerType !== 'mouse') return
					pointer.set(localX(event.clientX))
					setLens(1)
					setHovered(nearest(event.clientX))
					return
				}
				if (!held.moved && Math.abs(event.clientX - held.x) < 3) return
				held.moved = true
				setLens(0)
				setScrubbing(true)
				const at = positionAt(xs, localX(event.clientX))
				// A tick under the finger for each backup passed, where the device can give one
				const over = Math.round(at)
				if (held.touch && over !== held.over) navigator.vibrate?.(4)
				held.over = over
				onScrub(at)
			}}
			onPointerUp={() => endDrag(false)}
			onPointerCancel={() => endDrag(true)}
			onPointerLeave={() => {
				setLens(0)
				setHovered(null)
			}}
		>
			<div className='absolute inset-y-0' style={{left: offset, width}}>
				{/* Where the bubble stands is always there, so the bubble appears in place */}
				<motion.div className='pointer-events-none absolute -top-7 left-0 z-10 size-0' style={{x: bubbleX}}>
					<AnimatePresence>
						{bubble ? (
							<motion.div
								key='bubble'
								className='absolute top-0 left-0 -translate-x-1/2 rounded-full bg-[#2c2c31] px-2.5 py-1 text-11 leading-none whitespace-nowrap text-white/90 shadow-[0_4px_14px_-2px_rgba(0,0,0,0.5),inset_0_0_0_1px_rgba(255,255,255,0.06)]'
								initial={{opacity: 0, y: 3}}
								animate={{opacity: 1, y: 0}}
								exit={{opacity: 0, transition: {duration: 0.1}}}
								transition={{duration: 0.14, ease: 'easeOut'}}
							>
								{getSnapshotShortTitle(bubble, lang)}
							</motion.div>
						) : null}
					</AnimatePresence>
				</motion.div>

				{/* One mark for each backup. A day's first stands taller. */}
				{marks.map((mark) => (
					<Mark
						key={backups[mark.index].id}
						index={mark.index}
						x={xs[mark.index]}
						rank={backups[mark.index].id === 'current' ? 'now' : mark.gap > 1 || mark.label ? 'tall' : 'short'}
						pointer={pointer}
						pointed={pointed}
						lens={lens}
						still={still}
					/>
				))}

				{/* The playhead. It stands a little taller while it is held, clear of the labels. */}
				<motion.div
					aria-hidden
					className='pointer-events-none absolute top-[5px] left-0 h-[36px] w-[3px] origin-bottom -translate-x-1/2 rounded-full bg-white shadow-[0_0_10px_1px_rgba(255,255,255,0.45)]'
					style={{x: playheadX}}
					animate={{scaleY: scrubbing ? 1.14 : 1}}
					transition={{type: 'spring', stiffness: 500, damping: 30}}
				/>

				{labels.map((label) => (
					<span
						key={label.index}
						aria-hidden
						className={cn(
							'pointer-events-none absolute top-[42px] -translate-x-1/2 text-11 leading-none whitespace-nowrap',
							label.index === activeLabel ? 'text-white/90' : 'text-white/40',
							// One leaves before the one taking its place arrives
							isShown(label)
								? '[transition:color_200ms,opacity_200ms_80ms]'
								: 'opacity-0 [transition:color_200ms,opacity_100ms]',
						)}
						style={{left: label.x}}
					>
						{label.text}
					</span>
				))}
			</div>
		</div>
	)
}

// How a mark stands at rest, and how much taller the lens makes it. Under the
// lens the short ones nearly catch up with the tall.
const RANKS = {
	now: {className: 'h-[18px]', opacity: 0.7, rise: 0.55},
	tall: {className: 'h-[18px]', opacity: 0.45, rise: 0.55},
	short: {className: 'mt-[4px] h-[10px]', opacity: 0.25, rise: 1.4},
}

// One backup's mark. Under the lens it rises and steps aside, and the one a
// click would choose is lit. Only transforms and opacity change, and only for
// the marks within reach.
const Mark = memo(function Mark({
	index,
	x,
	rank,
	pointer,
	pointed,
	lens,
	still,
}: {
	index: number
	x: number
	rank: keyof typeof RANKS
	pointer: MotionValue<number>
	pointed: MotionValue<number>
	lens: MotionValue<number>
	// With reduced motion a mark is lit and nothing more
	still: boolean
}) {
	const {className, opacity: resting, rise} = RANKS[rank]
	// It meets the pointer at once, and settles in its own time behind it
	const reached = useTransform(() => (still ? 0 : lens.get() * lensAt(x, pointer.get())))
	const swell = useSpring(0, WAKE)
	useMotionValueEvent(reached, 'change', (to) => (to > swell.get() ? swell.jump(to) : swell.set(to)))
	const scaleY = useTransform(swell, (by) => 1 + by * rise)
	const aside = useTransform(() => (still ? 0 : lens.get() * partedBy(x, pointer.get())))
	// Lit by how close the pointer is counted in marks, not in pixels: whichever
	// mark is nearest is the brightest, however far apart they stand. It is the
	// one a click would choose, and it stands a little bolder for it.
	const lit = useTransform(() => lens.get() * Math.max(0, 1 - Math.abs(index - pointed.get()) / 1.5))
	const opacity = useTransform(lit, (by) => resting + (1 - resting) * by)
	const scaleX = useTransform(lit, (by) => (still ? 1 : 1 + by * 0.4))
	return (
		<motion.span
			aria-hidden
			className={cn('absolute top-[14px] w-[2px] -translate-x-1/2 rounded-full bg-white', className)}
			style={{left: x, x: aside, scaleX, scaleY, opacity}}
		/>
	)
})
