import {
	animate,
	motion,
	useMotionValue,
	useMotionValueEvent,
	useReducedMotion,
	useTransform,
	type MotionValue,
} from 'motion/react'
import {memo, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'

import stickerBgUrl from '@/features/files/assets/rewind-sticker-bg.svg'
import {EmbeddedFiles} from '@/features/files/components/embedded'
import {getSnapshotStickerLabel} from '@/features/files/components/rewind/snapshot-date-label'
import type {RewindBackup} from '@/features/files/hooks/use-rewind'
import {cn} from '@/lib/utils'
import type {SupportedLanguageCode} from '@/utils/language'

// The stack is a row of windows standing in depth, seen through one lens: the
// one in front is flat and at its own size, each one behind stands a step to
// the side, a step further away, and turned a little towards the middle.
// How far apart they stand, and the step at which one is out of sight: two
// stand on each side, and a third shows only on its way in or out
const STEP = 62
const DEPTH = 150
const TURN = 9
const REACH = 3
// How far the eye is from the window in front, in px. Far enough that a
// window's far edge does not stretch as it turns.
const PERSPECTIVE = 2400
// The cards in existence: every one that can show at once
const POOL = REACH * 2 + 1

// The width Files is laid out for inside the window, how far the window stands
// in from its card's edge on a large screen, and the smallest Files is drawn
const FILES_WIDTH = 1140
const WINDOW_INSET = 28
const MIN_SCALE = 0.86

// Where Files' list panel stands inside the window, at Files' own size: past
// the sidebar and below the toolbar. In the stack the panel belongs to the
// window, on every card, and the live list lies on it (see ListingContent).
const LIST_PANEL = {left: 248, top: 92, right: 24, bottom: 24, radius: 24}

const STICKER_FONT_LANGUAGES = ['en', 'de', 'es', 'fr', 'it', 'hu', 'nl', 'pt', 'tr']

const cardX = (d: number) => {
	const a = Math.abs(d)
	const reach = a <= 2 ? a : 2 + (a - 2) * 0.55
	return Math.sign(d) * reach * STEP
}
const cardZ = (d: number) => -Math.min(Math.abs(d), REACH) * DEPTH
// The past (left) turns its face to the right, what comes after to the left
const cardTurn = (d: number) => -Math.max(-1, Math.min(1, d)) * TURN
// Out of sight, a card costs the browser nothing to keep
const cardOpacity = (d: number) => Math.max(0, Math.min(1, REACH - Math.abs(d)))
const cardShade = (d: number) => Math.min(0.72, Math.abs(d) * 0.42)
// Whatever is nearer the front is drawn over what is further back. A card's
// own window is one above the card.
const cardLayer = (d: number) => 1000 - Math.round(Math.abs(d) * 100) * 2

// Files are only ever shown on the window in front. As that window leaves the
// front they dissolve out of it, and are gone before the next window passes
// it: by halfway nothing of them is left, so the one live copy of Files can be
// handed to the next window unseen, and develop on it as it arrives.
const FADE_BY = 0.42
const filesOpacity = (d: number) => {
	const t = Math.max(0, 1 - Math.abs(d) / FADE_BY)
	return t * t * (3 - 2 * t)
}
// How long the playhead has to have been left alone before files develop
const DWELL_MS = 110
// Passing windows at speed, the files stay away: they would only flicker
const SPEED_CLEAR = 8
const SPEED_GONE = 13

// A window's glass: the wallpaper behind it out of focus, and its edge, a
// hairline of light all the way round. It is painted once and then only moved.
function WindowGlass({url}: {url?: string}) {
	return (
		<>
			<div
				aria-hidden
				className='absolute -inset-16 bg-cover bg-center [filter:blur(28px)_brightness(0.42)_saturate(1.3)] contrast-more:hidden'
				style={url ? {backgroundImage: `url(${url})`} : undefined}
			/>
			<div aria-hidden className='absolute inset-0 bg-[#0d0d10]/50 contrast-more:bg-black' />
			<div
				aria-hidden
				className='pointer-events-none absolute inset-0 z-30 rounded-[inherit] shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07),inset_0_1px_0_0_rgba(255,255,255,0.08)]'
			/>
		</>
	)
}

// Where something that stands for backup `at` is in the stack
function useRide(at: MotionValue<number>, position: MotionValue<number>, spread: MotionValue<number>) {
	// How many backups it is from the playhead: negative is the past (left)
	const d = useTransform(() => at.get() - position.get())
	const x = useTransform(() => cardX(d.get()) * spread.get())
	const z = useTransform(() => cardZ(d.get()) * spread.get())
	const rotateY = useTransform(() => cardTurn(d.get()) * spread.get())
	const shade = useTransform(() => cardShade(d.get()))
	return {d, x, z, rotateY, shade}
}

const Card = memo(function Card({
	index,
	position,
	spread,
	label,
	wallpaperUrl,
	glassUrl,
	filesScale,
	stickerFont,
}: {
	index: number
	position: MotionValue<number>
	spread: MotionValue<number>
	label: string
	wallpaperUrl?: string
	glassUrl?: string
	// The size Files is drawn at inside a window (see RewindStage)
	filesScale: number
	stickerFont: boolean
}) {
	// A card is handed a new backup once it has left the stack (see RewindStage),
	// so the backup it stands for is a value that moves, like the playhead
	const at = useMotionValue(index)
	useLayoutEffect(() => at.set(index), [at, index])
	const {d, x, z, rotateY, shade} = useRide(at, position, spread)

	// Until the stack has fanned out, only the card in front shows
	const opacity = useTransform(() => cardOpacity(d.get()) * (Math.abs(d.get()) < 0.5 ? 1 : spread.get()))
	const zIndex = useTransform(() => cardLayer(d.get()))
	// A card's label is on the edge that shows: the left for the past, the right for what comes after
	const leftLabel = useTransform(() => Math.max(0, Math.min(1, -d.get() * 2 - 0.5)))
	const rightLabel = useTransform(() => Math.max(0, Math.min(1, d.get() * 2 - 0.5)))

	const sticker = (
		<div className='relative inline-flex items-center justify-center'>
			<img src={stickerBgUrl} alt='' className='h-8 w-auto' />
			{/* Printed on the sticker art, so it keeps the art's size */}
			<div
				className={cn(
					'absolute text-xs font-normal tracking-wide whitespace-nowrap text-black uppercase [--text-boost:0px]',
					stickerFont ? 'font-sticker' : 'font-sans',
				)}
			>
				{label}
			</div>
		</div>
	)

	return (
		<motion.div
			aria-hidden
			className='absolute inset-0 overflow-hidden rounded-2xl bg-black shadow-[0_24px_60px_-12px_rgba(0,0,0,0.7)] will-change-transform'
			style={{x, z, rotateY, opacity, zIndex}}
		>
			<div
				className='absolute inset-0 bg-cover bg-center'
				style={wallpaperUrl ? {backgroundImage: `url(${wallpaperUrl})`} : undefined}
			/>
			{/* Every card carries its own window, empty: Files develops on the one in front */}
			<div className='absolute inset-3 overflow-hidden rounded-2xl shadow-[0_18px_50px_-18px_rgba(0,0,0,0.75)] lg:inset-7'>
				<WindowGlass url={glassUrl} />
				{/* Where the files will be: the list's own panel, so a window passing by reads as Files, emptied */}
				<div
					className='absolute bg-white/4'
					style={{
						left: LIST_PANEL.left * filesScale,
						top: LIST_PANEL.top * filesScale,
						right: LIST_PANEL.right * filesScale,
						bottom: LIST_PANEL.bottom * filesScale,
						borderRadius: LIST_PANEL.radius * filesScale,
					}}
				/>
			</div>
			<motion.div className='absolute top-24 left-1 hidden md:block' style={{opacity: leftLabel}}>
				<div className='origin-top-left translate-y-full -rotate-[88deg]'>{sticker}</div>
			</motion.div>
			<motion.div className='absolute top-24 right-1 hidden md:block' style={{opacity: rightLabel}}>
				<div className='origin-top-right translate-y-full rotate-[88deg]'>{sticker}</div>
			</motion.div>
			<motion.div className='absolute inset-0 bg-black' style={{opacity: shade}} />
		</motion.div>
	)
})

// Files itself. It is drawn again only when what it shows changes: its folder,
// or the backup that folder is read from. The playhead passes a dozen backups
// on its way, and none of that reaches in here.
const StageFiles = memo(function StageFiles({
	path,
	onPath,
	mountedDir,
}: {
	path: string
	onPath: (path: string) => void
	mountedDir: string | null
}) {
	const pathAliases = useMemo(
		() =>
			mountedDir ? {['/Home']: `/Backups/${mountedDir}/Home`, ['/Apps']: `/Backups/${mountedDir}/Apps`} : undefined,
		[mountedDir],
	)
	return (
		<EmbeddedFiles
			mode='read-only'
			className='h-full'
			currentPath={path}
			onNavigate={onPath}
			pathAliases={pathAliases}
		/>
	)
})

export function RewindStage({
	backups,
	position,
	selectedIndex,
	held,
	spread,
	lang,
	wallpaperUrl,
	glassUrl,
	mountedDir,
	busy,
	stacked,
	path,
	onPath,
	children,
}: {
	backups: RewindBackup[]
	position: MotionValue<number>
	// The backup the playhead is going to, or rests on
	selectedIndex: number
	// 1 while the playhead is being dragged: nothing is opened until it is let go
	held: MotionValue<number>
	// 0 while Rewind opens with one card, 1 once its history has fanned out behind it
	spread: MotionValue<number>
	lang: SupportedLanguageCode
	wallpaperUrl?: string
	// The same wallpaper, small: it is only ever seen out of focus, through a window
	glassUrl?: string
	// The opened backup's directory, or null for the files as they are now
	mountedDir: string | null
	// The backup under the playhead is still being opened
	busy: boolean
	// False on a phone: the window alone, no cards behind it
	stacked: boolean
	// The folder on screen, as Files names it
	path: string
	onPath: (path: string) => void
	// What floats over the window's lower edge
	children?: React.ReactNode
}) {
	// A fixed handful of cards stands in for every backup. One that leaves the
	// stack on one side comes back, unseen, on the other as a different backup:
	// nothing is created or destroyed while time passes, so nothing has to be
	// drawn afresh in the middle of the motion.
	const [center, setCenter] = useState(() => Math.round(position.get()))
	useMotionValueEvent(position, 'change', (latest) => {
		const next = Math.round(latest)
		if (next !== center) setCenter(next)
	})
	const slots = useMemo(() => {
		if (!stacked) return []
		return Array.from({length: POOL}, (_, slot) => {
			// The backup nearest the playhead that this slot can stand for
			const offset = ((((slot - center) % POOL) + POOL + REACH) % POOL) - REACH
			const index = center + offset
			return index >= 0 && index < backups.length ? index : null
		})
	}, [backups.length, center, stacked])

	const stickerFont = STICKER_FONT_LANGUAGES.includes(lang)

	// Files is drawn at its own size wherever the window is wide enough to hold
	// it. On a smaller screen it is drawn a little smaller instead of being
	// squeezed, like a window seen from a step back.
	const stageRef = useRef<HTMLDivElement>(null)
	const [stageWidth, setStageWidth] = useState(0)
	useLayoutEffect(() => {
		const stage = stageRef.current
		if (!stage) return
		// offsetWidth, as the stage is itself scaled while Rewind opens
		const measure = () => setStageWidth(stage.offsetWidth)
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(stage)
		return () => observer.disconnect()
	}, [])
	const scale =
		stacked && stageWidth
			? Math.round(Math.min(1, Math.max(MIN_SCALE, (stageWidth - WINDOW_INSET * 2) / FILES_WIDTH)) * 1000) / 1000
			: stacked
				? MIN_SCALE
				: 1

	// The one live Files rides the window in front. `attached` is the backup
	// whose window it is on: it stays with the window that is leaving until its
	// files have dissolved, then moves, unseen, to the window that is coming.
	const reducedMotion = useReducedMotion()
	const attached = useMotionValue(Math.round(position.get()))
	const target = useRef(selectedIndex)
	// While the playhead is dragged the files stay away: they are not the files
	// of the backup under it, and they come back with the one it is let go on
	const present = useMotionValue(1)
	// On the window it has just moved to, Files develops: not at once, so a run
	// of quick steps passes windows without a flicker of files on each
	const developed = useMotionValue(1)
	const developing = useRef<{stop: () => void} | null>(null)
	const askedAt = useRef(0)

	const moveTo = (index: number) => {
		attached.set(index)
		developing.current?.stop()
		developed.set(0)
		const wait = Math.max(0, DWELL_MS - (performance.now() - askedAt.current)) / 1000
		developing.current = animate(developed, 1, {delay: wait, duration: 0.18, ease: 'easeOut'})
	}
	useMotionValueEvent(position, 'change', (at) => {
		if (attached.get() === target.current) return
		// Only ever while it cannot be seen: its window is no longer the nearest, or its files are gone
		if (Math.abs(attached.get() - at) >= 0.5 || windowOpacity.get() < 0.02) moveTo(target.current)
	})

	// The playhead was sent somewhere
	useLayoutEffect(() => {
		target.current = selectedIndex
		askedAt.current = performance.now()
		if (attached.get() === selectedIndex) {
			// Back to the window Files is on: it carries on from wherever it had got to
			developing.current?.stop()
			developing.current = animate(developed, 1, {duration: 0.16, ease: 'easeOut'})
		} else if (reducedMotion) {
			// Nothing travels, so nothing dissolves: the files change in place
			attached.set(selectedIndex)
		} else if (developed.get() < 1) {
			// Sent on before it had arrived: what had developed goes again, and Files moves on
			developing.current?.stop()
			developing.current = animate(developed, 0, {duration: 0.08, ease: 'easeOut'})
		}
	}, [attached, developed, reducedMotion, selectedIndex])

	// A new list of backups is not a journey: Files stays on the window in front
	useLayoutEffect(() => {
		attached.set(target.current)
		developing.current?.stop()
		developed.set(1)
	}, [attached, backups, developed])

	useEffect(() => {
		const follow = (holding: number) => {
			if (!holding) {
				attached.set(target.current)
				developing.current?.stop()
				developed.set(1)
			}
			return animate(present, holding ? 0 : 1, {duration: holding ? 0.12 : 0.24, ease: 'easeOut'})
		}
		let controls = follow(held.get())
		const stop = held.on('change', (holding) => {
			controls.stop()
			controls = follow(holding)
		})
		return () => {
			stop()
			controls.stop()
		}
	}, [attached, developed, held, present])

	// How fast the playhead is going, in backups a second. It is kept as a value
	// of its own, not read off the playhead when the files' opacity is worked
	// out: that happens only when something changes, so the speed at the
	// playhead's last move would stand for as long as nothing else moved. A
	// playhead that is put somewhere mid-flight (the list of backups changed)
	// would leave the files hidden for good.
	const speed = useMotionValue(0)
	const lastMove = useRef({at: position.get(), time: 0})
	const slowing = useRef<{stop: () => void} | null>(null)
	const resting = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	useMotionValueEvent(position, 'change', (at) => {
		const now = performance.now()
		const elapsed = now - lastMove.current.time
		slowing.current?.stop()
		// A first move after a rest says nothing about speed yet
		speed.set(elapsed > 100 ? 0 : (Math.abs(at - lastMove.current.at) / Math.max(8, elapsed)) * 1000)
		lastMove.current = {at, time: now}
		clearTimeout(resting.current)
		resting.current = setTimeout(() => {
			slowing.current = animate(speed, 0, {duration: 0.12, ease: 'easeOut'})
		}, 50)
	})
	useEffect(
		() => () => {
			clearTimeout(resting.current)
			slowing.current?.stop()
		},
		[],
	)

	const ride = useRide(attached, position, spread)
	const windowLayer = useTransform(() => cardLayer(ride.d.get()) + 1)
	const windowOpacity = useTransform(() => {
		const still = 1 - Math.max(0, Math.min(1, (speed.get() - SPEED_CLEAR) / (SPEED_GONE - SPEED_CLEAR)))
		return filesOpacity(ride.d.get()) * present.get() * developed.get() * still
	})
	// A phone has no stack: its one window gives way a little, the way time is going
	const aloneX = useTransform(() => Math.max(-1, Math.min(1, ride.d.get())) * 36)
	const aloneScale = useTransform(() => 1 - Math.min(1, Math.abs(ride.d.get())) * 0.04)

	// A backup that had to be opened arrives after the window has: its files
	// settle in out of the dimmed ones. One that was ready comes with the window.
	// Only the files do: the sidebar and the toolbar around them have not changed.
	const filesRef = useRef<HTMLDivElement>(null)
	const shownDir = useRef(mountedDir)
	useLayoutEffect(() => {
		if (shownDir.current === mountedDir) return
		shownDir.current = mountedDir
		const files = filesRef.current
		if (reducedMotion || !files || windowOpacity.get() < 0.95) return
		if (Number(getComputedStyle(files).opacity) < 0.95) return
		files
			.querySelector('[data-files-listing-content]')
			?.animate([{opacity: 0.25}, {opacity: 1}], {duration: 300, easing: 'cubic-bezier(0.22, 1, 0.36, 1)'})
	}, [mountedDir, reducedMotion, windowOpacity])

	return (
		// isolate: the cards are stacked by z-index among themselves, and must not
		// rise above what stands outside the stage (the ruler's date bubble)
		<div ref={stageRef} className='relative isolate size-full' style={{perspective: PERSPECTIVE}}>
			{slots.map((index, slot) =>
				index === null ? null : (
					<Card
						key={slot}
						index={index}
						position={position}
						spread={spread}
						label={getSnapshotStickerLabel(index, backups, lang)}
						wallpaperUrl={wallpaperUrl}
						glassUrl={glassUrl}
						filesScale={scale}
						stickerFont={stickerFont}
					/>
				),
			)}

			{/* Files itself, the one live copy. It stands where its window does, turn
			    for turn: in the stack that is a card's window, whose glass it lies on */}
			<motion.div
				className='pointer-events-none absolute inset-0 will-change-transform'
				style={
					stacked
						? {x: ride.x, z: ride.z, rotateY: ride.rotateY, zIndex: windowLayer}
						: {x: aloneX, scale: aloneScale, zIndex: 2000}
				}
			>
				<div
					className={cn(
						'pointer-events-auto absolute overflow-hidden rounded-2xl',
						stacked ? 'inset-3 lg:inset-7' : 'inset-0',
					)}
					style={{'--rewind-scale': scale} as React.CSSProperties}
					data-rewind-stacked={stacked ? '' : undefined}
				>
					{/* A phone has no stack, so no card to lend its window */}
					{stacked ? null : <WindowGlass url={glassUrl} />}

					<motion.div className='absolute inset-0 will-change-[opacity]' style={{opacity: windowOpacity}}>
						{/* A thread of light along the top edge while a backup is being opened */}
						<div
							aria-hidden
							className={cn(
								'umbrel-rewind-opening absolute inset-x-0 top-0 z-10 h-[2px] overflow-hidden transition-opacity duration-300',
								busy ? 'opacity-100 delay-300' : 'opacity-0',
							)}
						/>

						{/* Without drag-and-drop, text selection is off across the embedded Files */}
						<div
							ref={filesRef}
							className={cn(
								'absolute inset-0 origin-top-left scale-[var(--rewind-scale)] px-3 pt-4 pb-3 transition-opacity duration-200 ease-out select-none md:px-6 md:pt-6 md:pb-6',
								busy ? 'pointer-events-none opacity-50 delay-150' : 'opacity-100',
							)}
							style={{width: `calc(100% / ${scale})`, height: `calc(100% / ${scale})`}}
						>
							<StageFiles path={path} onPath={onPath} mountedDir={mountedDir} />
						</div>
						{children}
					</motion.div>
				</div>
			</motion.div>
		</div>
	)
}
