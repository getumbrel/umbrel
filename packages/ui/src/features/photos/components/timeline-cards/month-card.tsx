import {memo, useEffect, useRef, type MouseEvent} from 'react'
import {useTranslation} from 'react-i18next'
import {Link} from 'react-router-dom'

import {titleShadowClass} from '@/features/photos/components/actions-bar/title-shadow'
import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {CountsLine, useCardLines} from '@/features/photos/components/timeline-cards/card-lines'
import {
	cardFocusClass,
	CardPhoto,
	cardWordsClass,
	coverScrim,
	useEdgePress,
	useHeld,
} from '@/features/photos/components/timeline-cards/card-photo'
import {FACT_SEPARATOR, joinFacts, monthTitle} from '@/features/photos/components/timeline-cards/card-text'
import {atOfMonth} from '@/features/photos/components/timeline-cards/level'
import type {MonthCard as MonthCardData} from '@/features/photos/components/timeline-cards/types'
import {useYearRecord} from '@/features/photos/components/timeline-cards/use-year-record'
import {usePhotosView} from '@/features/photos/components/view-context'
import {cn} from '@/lib/utils'

// A pointer resting on a month this long is likely to open it
const HOVER_INTENT_MS = 150

// One month, as a card: its photo, its name, and how much it holds (and where
// it went, when a trip made most of it). It names its year too, as a card
// is read on its own as often as under its year's heading.
// Opening it opens its photos.
export const MonthCard = memo(function MonthCard({
	month,
	card,
	videos,
	settled,
	x,
	y,
	width,
	height,
	radius,
	compact,
	index,
	tabbable,
	onPrefetch,
}: {
	month: MonthKey
	// What its year's record says of it (see MonthCards), and of the year:
	// how many videos the year holds, and whether more is still to come
	card: MonthCardData | undefined
	videos: number | undefined
	settled: boolean
	// Where it sits in the list, in px
	x: number
	y: number
	width: number
	height: number
	radius: number
	// A phone's: square, with smaller type
	compact: boolean
	index: number
	// The one card of the list the Tab key stops at
	tabbable: boolean
	// The month is about to be opened: its photos can be asked for
	onPrefetch: (key: MonthKey) => void
}) {
	const {t, i18n} = useTranslation()
	const language = i18n.language
	const {levels} = usePhotosView()
	const lines = useCardLines({
		count: card?.count ?? 0,
		// The month's own, when its year's videos were few enough to be read
		// month by month; and a year with no videos has none in any month
		videos: card?.videos ?? (videos === 0 ? 0 : undefined),
		extra: card?.place,
		settled,
	})
	const cover = useHeld(card?.cover, (a, b) => a.id === b.id)
	const facts = joinFacts([...lines.counts.map((counted) => counted.text), ...(lines.extra ? [lines.extra] : [])])
	const linkRef = useRef<HTMLAnchorElement>(null)
	const hover = useRef(0)
	// (A card scrolled away under a resting pointer asks for nothing)
	useEffect(() => () => window.clearTimeout(hover.current), [])
	const open = (event: MouseEvent<HTMLElement>) => {
		// Left to the browser: a click that opens a tab, a window or a download
		if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
		event.preventDefault()
		const bounds = linkRef.current?.getBoundingClientRect()
		levels.open(
			'days',
			atOfMonth(month),
			bounds && {x: bounds.left + bounds.width / 2, y: bounds.top + bounds.height / 2},
		)
	}
	// A press at the card's very edge, which the card's give took the click of
	// (see useEdgePress): opened as the click on its link would have
	const edge = useEdgePress<true>()
	const pad = compact ? 12 : 18
	// The title, a month and its year, comes down a little where a card is
	// too narrow to hold it whole: "September 2025", the longest in English,
	// is about 8 of its ems wide. Anything longer still is cut.
	const titleSize = `min(calc(${compact ? 18 : 25}px + var(--text-boost, 0px)), ${(width - 2 * pad) / 8}px)`
	return (
		<div
			role='listitem'
			className='absolute'
			style={{insetInlineStart: x, top: y, width, height}}
			onPointerDownCapture={edge.begin}
			onClick={(event) => edge.landed(event) && open(event)}
		>
			<Link
				ref={linkRef}
				to={levels.hrefTo('days', atOfMonth(month))}
				data-card={index}
				tabIndex={tabbable ? 0 : -1}
				aria-label={t('photos-timeline.month-label', {month: monthTitle(month, language), counts: facts})}
				draggable={false}
				onClick={open}
				// (A finger that comes down on a card is as likely scrolling: its tap asks soon enough)
				onPointerDown={(event) => {
					edge.down(true, event)
					if (event.pointerType === 'mouse') onPrefetch(month)
				}}
				onPointerEnter={(event) => {
					if (event.pointerType !== 'mouse') return
					window.clearTimeout(hover.current)
					hover.current = window.setTimeout(() => onPrefetch(month), HOVER_INTENT_MS)
				}}
				onPointerLeave={() => window.clearTimeout(hover.current)}
				className={cn(
					'group/month relative isolate block h-full w-full overflow-hidden bg-white/6 select-none [-webkit-touch-callout:none] supports-[overflow:clip]:overflow-clip',
					// Gives a little under the pointer or the finger that presses it
					'motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:active:scale-[0.985]',
					cardFocusClass,
				)}
				style={{borderRadius: radius}}
			>
				{/* Under a resting pointer the photo drifts in like a slow camera push,
				    and leaving lets it back at once: the album card's motion, turned down */}
				<span
					aria-hidden
					className='absolute inset-0 motion-safe:transition-transform motion-safe:duration-300 motion-safe:ease-out motion-safe:[@media(hover:hover)]:group-hover/month:scale-[1.07] motion-safe:[@media(hover:hover)]:group-hover/month:duration-[6s] motion-safe:[@media(hover:hover)]:group-hover/month:ease-linear'
				>
					<CardPhoto cover={cover} width={width} height={height} className='absolute inset-0' />
				</span>
				{cover && (
					<span
						aria-hidden
						className='pointer-events-none absolute inset-x-0 bottom-0 h-[70%]'
						style={{background: coverScrim(cover.tint)}}
					/>
				)}
				{/* A hairline inside the edge, so a dark photo keeps one. Under the
				    words, not over them: the words are on a layer of their own (they
				    dissolve with the scroll), and anything drawn over a layer needs
				    one too, the size of the card, for every card on screen. */}
				<span
					aria-hidden
					className='pointer-events-none absolute inset-0 rounded-[inherit] shadow-[inset_0_0_0_1px_rgb(255_255_255/0.1)]'
				/>
				<span
					aria-hidden
					className={cn(
						'pointer-events-none absolute inset-x-0 bottom-0 flex flex-col text-white',
						titleShadowClass,
						cardWordsClass,
					)}
					style={{paddingInline: pad, paddingBottom: compact ? 10 : 14}}
				>
					<span className='truncate leading-[1.15] font-bold -tracking-[0.025em]' style={{fontSize: titleSize}}>
						{monthTitle(month, language)}
					</span>
					{/* One line, and what does not fit on it is left off whole: its place
					    first, then its videos. A fact cut short by an ellipsis ("58
					    photos, 1 vid…") says less than the fact before it alone. Only
					    the first, on a card too narrow for even that, is cut. */}
					<span
						className='flex h-[1lh] flex-wrap overflow-hidden leading-[1.35] text-white/72 *:max-w-full *:first:truncate'
						style={{fontSize: `calc(${compact ? 12 : 13.5}px + var(--text-boost, 0px))`, ...lines.style}}
					>
						<CountsLine counts={lines.drawn} form={lines.form} separator={FACT_SEPARATOR} />
						{lines.extra && <span className='whitespace-pre'>{FACT_SEPARATOR + lines.extra}</span>}
					</span>
				</span>
			</Link>
		</div>
	)
})

// The cards of one year's months that are near the screen. A year's record
// carries all of its months, so it is read once here for however many of
// them are drawn.
export const MonthCards = memo(function MonthCards({
	year,
	cards,
	radius,
	compact,
	tabbable,
	onPrefetch,
}: {
	year: number
	// Each card to draw: its month, its place in the run of all the cards, and where it sits
	cards: readonly {month: MonthKey; index: number; x: number; y: number; width: number; height: number}[]
	radius: number
	compact: boolean
	// The place of the card the Tab key stops at
	tabbable: number
	onPrefetch: (key: MonthKey) => void
}) {
	const record = useYearRecord(year)
	return cards.map(({month, index, x, y, width, height}) => (
		<MonthCard
			key={month}
			month={month}
			card={record.months.find((candidate) => candidate.key === month)}
			videos={record.videos}
			settled={record.settled}
			x={x}
			y={y}
			width={width}
			height={height}
			radius={radius}
			compact={compact}
			index={index}
			tabbable={index === tabbable}
			onPrefetch={onPrefetch}
		/>
	))
})
