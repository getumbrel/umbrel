import {
	memo,
	useEffect,
	useMemo,
	useRef,
	useState,
	type CSSProperties,
	type KeyboardEvent,
	type MouseEvent,
} from 'react'
import {useTranslation} from 'react-i18next'
import {Link} from 'react-router-dom'

import {titleShadowClass} from '@/features/photos/components/actions-bar/title-shadow'
import {yearOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {CountsLine, useCardLines} from '@/features/photos/components/timeline-cards/card-lines'
import {
	cardFocusClass,
	CardPhoto,
	cardRingClass,
	cardWordsClass,
	coverScrim,
	useEdgePress,
	useHeld,
} from '@/features/photos/components/timeline-cards/card-photo'
import {heroWidth, SEAM, type YearsMode} from '@/features/photos/components/timeline-cards/card-rows'
import {FACT_SEPARATOR, joinFacts, monthNames, monthTitle} from '@/features/photos/components/timeline-cards/card-text'
import {atOfMonth} from '@/features/photos/components/timeline-cards/level'
import {segmentLevels} from '@/features/photos/components/timeline-cards/skim'
import type {Cover} from '@/features/photos/components/timeline-cards/types'
import {useSkim} from '@/features/photos/components/timeline-cards/use-skim'
import {coverSlots, useYearRecord} from '@/features/photos/components/timeline-cards/use-year-record'
import {usePhotosView} from '@/features/photos/components/view-context'
import {cn} from '@/lib/utils'

// How a year's words are set at each of the card's shapes (see YearsMode):
// the padding they keep from the hero's edges, and their sizes in px
// … where the month's chip stands in from the hero's corner (its label is
// 12px in from its own edge, which on the larger cards puts it on the words'
// own column), and how far up from the hero's foot the bar of months is: half
// way between the words and the edge
const TYPE: Record<
	YearsMode,
	{pad: number; bottom: number; year: number; story: number; counts: number; chip: number; bar: number}
> = {
	wide: {pad: 32, bottom: 28, year: 58, story: 17, counts: 14, chip: 20, bar: 14},
	plain: {pad: 32, bottom: 28, year: 52, story: 17, counts: 14, chip: 20, bar: 14},
	phone: {pad: 18, bottom: 16, year: 46, story: 16, counts: 13, chip: 14, bar: 7},
	pair: {pad: 18, bottom: 16, year: 40, story: 16, counts: 13, chip: 14, bar: 7},
}

// A year that has been read through and has fewer covers than its card has
// room for gives the room back to its hero after this long
const ALONE_AFTER_MS = 1500

// Every size grows with the Larger text setting, as all of Photos' text does
const sized = (px: number) => `calc(${px}px + var(--text-boost, 0px))`
// A row of text `px` large in the room a row of `room` px takes: its height
// is the room's whatever is set in it
const row = (px: number, room: number): CSSProperties => ({
	fontSize: sized(px),
	height: `calc(${sized(room)} * 1.3)`,
	lineHeight: `calc(${sized(room)} * 1.3)`,
})

// One year, as a card: a photograph that stands for it, the year, what made
// it different (when there is something to say), and how much it holds. On a
// card wide enough, and for a year with the covers for it, two more photos
// from other times of the year stand beside the hero.
//
// At rest that is all it is. A mouse that comes to it can skim it: moved
// across the hero it shows the year month by month, a bar of twelve segments
// along the hero's foot saying which (and, by how bright each is, when the
// year happened), and each photo names its month. A click opens what is
// under the pointer: that month's photos. A finger or the Enter key, which
// chose only the year, open it as its months; the arrow keys skim a focused
// card, and Enter then opens the month shown.
export const YearCard = memo(function YearCard({
	year,
	x,
	y,
	width,
	height,
	mode,
	radius,
	index,
	tabbable,
	read,
	skimKeys,
	onAnnounce,
	onPrefetch,
}: {
	year: number
	// Where it sits in the list, in px
	x: number
	y: number
	width: number
	height: number
	mode: YearsMode
	radius: number
	index: number
	// The one card of the list the Tab key stops at
	tabbable: boolean
	// The card is near enough to the screen for its covers to be asked for
	// (until then it shows what is already known of its year)
	read: boolean
	// Left and right skim the card. Not where two cards share a row: there
	// they go from one to the other (see YearsView).
	skimKeys: boolean
	// Says something to a screen reader, politely (the month a key skimmed to)
	onAnnounce: (text: string) => void
	// A month is about to be opened: its photos can be asked for
	onPrefetch: (key: MonthKey) => void
}) {
	const {t, i18n} = useTranslation()
	const language = i18n.language
	const {levels} = usePhotosView()
	const record = useYearRecord(year, {enabled: read})
	const type = TYPE[mode]
	const names = monthNames(language)
	const cardRef = useRef<HTMLDivElement>(null)

	// The twelve calendar months: how many items each holds (and how many of
	// them are videos, where that is known), and its cover
	const {counts, videos, covers, keys} = useMemo(() => {
		const counts = Array.from({length: 12}, () => 0)
		const videos: (number | undefined)[] = Array.from({length: 12}, () => undefined)
		const covers: (Cover | undefined)[] = Array.from({length: 12}, () => undefined)
		const keys: (MonthKey | undefined)[] = Array.from({length: 12}, () => undefined)
		for (const month of record.months) {
			if (yearOf(month.key) !== year) continue
			const at = month.key - year * 12
			counts[at] = month.count
			videos[at] = month.videos
			covers[at] = month.cover
			keys[at] = month.key
		}
		return {counts, videos, covers, keys}
	}, [record.months, year])
	const levelsOfBar = useMemo(() => segmentLevels(counts), [counts])

	// What the card shows of the year: its hero, and two highlights where the
	// card is wide and the year has the months for them. Its shape is known
	// from the calendar, before any cover is (see coverSlots), so a card is
	// the shape it will be from its first frame: its covers arrive hero first,
	// each into a slot that was waiting for it, and nothing on it moves.
	const known = record.covers
		.map((key) => record.months.find((month) => month.key === key))
		.flatMap((month) => (month?.cover ? [{key: month.key, cover: month.cover}] : []))
	// A highlight is never left empty, though: a year read through that came
	// to fewer than three covers is its hero alone. Not on the instant, since
	// a cover that has just gone (deleted, a moment before the next is picked)
	// would have the card change shape twice.
	const short = record.settled && known.length < 3
	const [alone, setAlone] = useState(short)
	if (alone && !short) setAlone(false)
	useEffect(() => {
		if (!short || alone) return
		const timer = window.setTimeout(() => setAlone(true), ALONE_AFTER_MS)
		return () => window.clearTimeout(timer)
	}, [short, alone])
	const three = mode === 'wide' && coverSlots(record.months.length) === 3 && !alone
	const hero = useHeld(known[0], (a, b) => a.key === b.key && a.cover.id === b.cover.id)
	const highlights = three ? [known[1], known[2]] : []
	const heroW = three ? heroWidth(width) : width
	const sideW = width - heroW - SEAM
	const sideH = (height - SEAM) / 2

	const skim = useSkim({
		months: counts,
		coverOf: (month) => covers[month],
		pad: type.pad,
		// (The same test CardPhoto makes of the hero's slot)
		sharp: heroW * (typeof devicePixelRatio === 'number' ? devicePixelRatio : 1) > 700,
		onRest: (month) => {
			const key = keys[month]
			if (key !== undefined) onPrefetch(key)
		},
	})
	const heroMonth = hero ? hero.key - year * 12 : undefined
	// The month the hero is showing: the one skimmed to, or its own
	const shownMonth = skim.month ?? heroMonth
	const skimmedKey = skim.month === undefined ? undefined : keys[skim.month]

	const lines = useCardLines({
		count: record.count,
		videos: record.videos,
		extra: record.story,
		settled: record.settled,
	})
	const countsText = joinFacts(lines.counts.map((counted) => counted.text))
	// The card's name, for a screen reader: everything on it, in full
	const name =
		skimmedKey !== undefined
			? t('photos-timeline.month-label', {
					month: monthTitle(skimmedKey, language),
					counts: joinFacts(lines.countsFor(counts[skim.month!]!, videos[skim.month!]).map((counted) => counted.text)),
				})
			: lines.extra
				? t('photos-timeline.year-label-story', {year, counts: countsText, story: lines.extra})
				: t('photos-timeline.year-label', {year, counts: countsText})

	// What opening the card opens: the month it is skimmed to as its photos,
	// the year as its months otherwise
	const href = skimmedKey !== undefined ? levels.hrefTo('days', atOfMonth(skimmedKey)) : levels.hrefTo('months', {year})
	const centre = () => {
		const bounds = cardRef.current?.getBoundingClientRect()
		return bounds ? {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2} : undefined
	}
	// Left to the browser: a click that opens a tab, a window or a download
	const plain = (event: MouseEvent) =>
		event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey
	// What a click was made with: a mouse, a finger, a pen, or (a click that no
	// pointer came down for) a key or a screen reader. The click says so itself
	// where the browser makes it a pointer's event; where it does not, the
	// pointer that came down on the card just before it did.
	const pressedWith = useRef<string | undefined>(undefined)
	const clickedWith = (event: MouseEvent) => {
		const said = (event.nativeEvent as PointerEvent).pointerType as string | undefined
		const pressed = pressedWith.current
		pressedWith.current = undefined
		return said || (event.detail === 0 ? undefined : pressed) || 'key'
	}
	const openHero = (event: MouseEvent<HTMLElement>) => {
		const by = clickedWith(event)
		if (!plain(event)) return
		event.preventDefault()
		// A mouse is always over some month, so its click means that month. A
		// finger chose the year; so did Enter, unless the arrows chose a month.
		const byMouse = by === 'mouse'
		const month = byMouse ? skim.monthAt(event.clientX) : skim.month
		const key = month === undefined ? undefined : keys[month]
		if (key !== undefined) levels.open('days', atOfMonth(key), centre())
		else levels.open('months', {year}, centre())
	}
	const openHighlight = (key: MonthKey) => (event: MouseEvent<HTMLElement>) => {
		const by = clickedWith(event)
		if (!plain(event)) return
		event.preventDefault()
		// A tap anywhere on the card opens the year; a mouse, or a screen
		// reader on this photo's own link, opens the photo's month
		if (by === 'touch' || by === 'pen') levels.open('months', {year}, centre())
		else levels.open('days', atOfMonth(key), centre())
	}
	// A press at the card's very edge, which the card's give took the click of
	// (see useEdgePress): opened as the click on its link would have
	const edge = useEdgePress<'hero' | MonthKey>()
	const openAtEdge = (event: MouseEvent<HTMLElement>) => {
		const on = edge.landed(event)
		if (on === 'hero') openHero(event)
		else if (on !== undefined) openHighlight(on)(event)
	}
	const onKeyDown = (event: KeyboardEvent<HTMLAnchorElement>) => {
		if (event.metaKey || event.ctrlKey || event.altKey) return
		const rtl = getComputedStyle(event.currentTarget).direction === 'rtl'
		if (skimKeys && (event.key === 'ArrowLeft' || event.key === 'ArrowRight')) {
			event.preventDefault()
			event.stopPropagation()
			const forward = (event.key === 'ArrowRight') !== rtl
			const month = skim.step(forward ? 1 : -1)
			if (month === undefined || month === skim.month) return
			onAnnounce(
				t('photos-timeline.month-label', {
					month: names[month],
					counts: joinFacts(lines.countsFor(counts[month]!, videos[month]).map((counted) => counted.text)),
				}),
			)
		} else if (event.key === 'Escape' && skim.month !== undefined) {
			event.preventDefault()
			event.stopPropagation()
			skim.clear()
		}
	}

	return (
		<div
			role='listitem'
			className='absolute'
			style={{insetInlineStart: x, top: y, width, height}}
			onPointerDownCapture={edge.begin}
			onClick={openAtEdge}
		>
			<div
				ref={cardRef}
				data-skim={skim.engaged ? '' : undefined}
				className={cn(
					'group/card relative isolate grid h-full w-full overflow-hidden bg-white/6 supports-[overflow:clip]:overflow-clip',
					// Gives a little under the pointer or the finger that presses it
					'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:has-[a:active]:scale-[0.988]',
					// The card is what the keyboard is on, not its hero: the ring goes
					// round the whole of it, in its own corners
					cardRingClass,
				)}
				style={
					{
						borderRadius: radius,
						['--card-radius' as string]: `${radius}px`,
						gap: SEAM,
						gridTemplateColumns: three ? `${heroW}px ${sideW}px` : '1fr',
						gridTemplateRows: three ? '1fr 1fr' : '1fr',
					} as CSSProperties
				}
				onPointerDownCapture={(event) => {
					pressedWith.current = event.pointerType
				}}
				onPointerMove={skim.onPointerMove}
				onPointerLeave={skim.leave}
			>
				<Link
					ref={skim.heroRef as React.Ref<HTMLAnchorElement>}
					to={href}
					data-card={index}
					tabIndex={tabbable ? 0 : -1}
					aria-label={name}
					draggable={false}
					onClick={openHero}
					onKeyDown={onKeyDown}
					onBlur={() => skim.month !== undefined && skim.leave()}
					onPointerDown={(event) => {
						edge.down('hero', event)
						if (event.pointerType !== 'mouse') return
						const month = skim.monthAt(event.clientX)
						const key = month === undefined ? undefined : keys[month]
						if (key !== undefined) onPrefetch(key)
					}}
					className={cn(
						'relative block min-h-0 min-w-0 select-none [-webkit-touch-callout:none]',
						'outline-hidden',
						three ? 'row-span-2 rounded-s-(--card-radius)' : 'rounded-(--card-radius)',
					)}
				>
					<CardPhoto cover={hero?.cover} width={heroW} height={height} className='absolute inset-0' />
					{/* The skim's frames: written to directly (see useSkim) */}
					{[0, 1].map((layer) => (
						<img
							key={layer}
							ref={(element) => {
								skim.layers.current[layer as 0 | 1] = element
							}}
							alt=''
							aria-hidden
							draggable={false}
							decoding='async'
							className='pointer-events-none absolute inset-0 h-full w-full object-cover opacity-0'
						/>
					))}
					{hero && (
						<span
							aria-hidden
							className='pointer-events-none absolute inset-x-0 bottom-0 z-[3] h-[62%]'
							style={{background: coverScrim(hero.cover.tint)}}
						/>
					)}
					{shownMonth !== undefined && (
						<Chip className='z-[4]' style={{insetInlineStart: type.chip, top: type.chip}}>
							{names[shownMonth]}
						</Chip>
					)}
					{/* The twelve months of the year: which hold photos and how many,
					    and the one the hero is showing */}
					<span
						aria-hidden
						className='pointer-events-none absolute z-[4] flex gap-1 opacity-0 transition-opacity duration-150 ease-out group-data-[skim]/card:opacity-100'
						style={{insetInline: type.pad, bottom: type.bar}}
					>
						{levelsOfBar.map((level, at) => (
							<i
								key={at}
								className='h-[3px] flex-1 rounded-full bg-white'
								style={{opacity: at === shownMonth ? 1 : level}}
							/>
						))}
					</span>
					{/* The year and its lines leave together as the card goes under the
					    bar (see cardWordsClass): a card that still said where it went
					    and how much it held, and no longer which year it was, said nothing */}
					<span
						aria-hidden
						className={cn(
							'pointer-events-none absolute inset-x-0 bottom-0 z-[4] flex flex-col text-white',
							titleShadowClass,
							cardWordsClass,
						)}
						style={{paddingInline: type.pad, paddingBottom: type.bottom}}
					>
						{/* (Pulled in by the space a 2 keeps to its left, so the digits
						    stand on the same edge as the lines under them) */}
						<span
							className='-ms-[0.06em] leading-[0.95] font-bold -tracking-[0.035em] tabular-nums'
							style={{fontSize: sized(type.year)}}
						>
							{year}
						</span>
						{/* Two rows under the year, whether or not their words have come:
						    the year stands where it stands on every card. A year with a
						    story has it under the year and its counts under that; one
						    with none has its counts under the year. */}
						<span
							className='flex flex-col'
							style={{marginTop: mode === 'phone' || mode === 'pair' ? 7 : 9, ...lines.style}}
						>
							{lines.extra ? (
								<span className='truncate font-semibold -tracking-[0.02em]' style={row(type.story, type.story)}>
									{lines.extra}
								</span>
							) : (
								<span className='truncate text-white/72' style={row(type.counts, type.story)}>
									<CountsLine counts={lines.drawn} form={lines.form} separator={FACT_SEPARATOR} />
								</span>
							)}
							<span className='truncate text-white/72' style={row(type.counts, type.counts)}>
								{lines.extra ? <CountsLine counts={lines.drawn} form={lines.form} separator={FACT_SEPARATOR} /> : null}
							</span>
						</span>
					</span>
				</Link>
				{highlights.map((highlight, at) => {
					const corner = at === 0 ? 'rounded-se-(--card-radius)' : 'rounded-ee-(--card-radius)'
					// Its cover is still on its way: the slot it is coming to
					if (!highlight) return <span key={at} aria-hidden className={cn('min-h-0 min-w-0 bg-white/6', corner)} />
					const {key, cover} = highlight
					return (
						<Link
							key={at}
							to={levels.hrefTo('days', atOfMonth(key))}
							tabIndex={-1}
							aria-label={monthTitle(key, language)}
							draggable={false}
							onClick={openHighlight(key)}
							onPointerDown={(event) => {
								edge.down(key, event)
								if (event.pointerType === 'mouse') onPrefetch(key)
							}}
							className={cn(
								'relative block min-h-0 min-w-0 select-none [-webkit-touch-callout:none]',
								corner,
								cardFocusClass,
							)}
						>
							<CardPhoto cover={cover} width={sideW} height={sideH} className='absolute inset-0' />
							<Chip small className='start-2.5 top-2.5 z-[4]'>
								{names[key - year * 12]}
							</Chip>
						</Link>
					)
				})}
				{/* A hairline inside the edge, so a dark photo keeps one: the album
				    cards'. Over the photos and their shade, under the words: the
				    words are on a layer of their own (they dissolve with the scroll),
				    and anything drawn over a layer needs one too, the size of the card. */}
				<span
					aria-hidden
					className='pointer-events-none absolute inset-0 z-[3] rounded-[inherit] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]'
				/>
			</div>
		</div>
	)
})

// A photo's month, named while a pointer is in the card
function Chip({
	small = false,
	className,
	style,
	children,
}: {
	small?: boolean
	className?: string
	style?: CSSProperties
	children: React.ReactNode
}) {
	return (
		<span
			aria-hidden
			style={style}
			className={cn(
				// (Glass only while it shows: a backdrop filter is paid for even at no opacity)
				'pointer-events-none absolute rounded-full bg-[rgb(20_20_22/0.42)] font-semibold -tracking-[0.01em] whitespace-nowrap text-white opacity-0 transition-opacity duration-150 ease-out group-data-[skim]/card:opacity-100 group-data-[skim]/card:backdrop-blur-md group-data-[skim]/card:backdrop-saturate-150',
				small ? 'px-2.5 py-1 text-12' : 'px-3 py-1.5 text-13',
				className,
			)}
		>
			{children}
		</span>
	)
}
