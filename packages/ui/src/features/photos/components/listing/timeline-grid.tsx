import {useReducedMotion} from 'motion/react'
import {
	memo,
	useCallback,
	useEffect,
	useLayoutEffect,
	useMemo,
	useReducer,
	useRef,
	useState,
	type ReactNode,
} from 'react'
import {useTranslation} from 'react-i18next'
import {TbLoader} from 'react-icons/tb'

import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {FadedScroller} from '@/features/photos/components/listing/faded-scroller'
import {TileCanvas, useDevicePixelRatio, type TileCanvasHandle} from '@/features/photos/components/listing/gpu'
import {
	atlasPlan,
	bandFor,
	cellForBand,
	GPU_OVERSCAN,
	noteContextLoss,
	webgl2Limits,
} from '@/features/photos/components/listing/gpu/capability'
import {thumbSizeForTile} from '@/features/photos/components/listing/item-thumbnail'
import {ItemTile} from '@/features/photos/components/listing/item-tile'
import {LIVE_MIN_TILE, useLiveHover} from '@/features/photos/components/listing/live-hover'
import {attachPinch} from '@/features/photos/components/listing/pinch'
import {ReflowMotion} from '@/features/photos/components/listing/reflow-motion'
import {isWholeLibrary} from '@/features/photos/components/listing/route-filter'
import type {Frame} from '@/features/photos/components/listing/surface'
import {ThumbnailQueue} from '@/features/photos/components/listing/thumbnail-queue'
import {TileLayer} from '@/features/photos/components/listing/tile-layer'
import {createTileLift} from '@/features/photos/components/listing/tile-lift'
import {DateScrubber} from '@/features/photos/components/listing/time-rail/date-scrubber'
import {
	firstIndexBefore,
	monthKeyOf,
	monthNamedAt,
	monthRange,
	monthsFromItems,
	monthStartUtc,
	railDomain,
	scrollForTime,
	scrollNamingMonth,
	type MonthKey,
} from '@/features/photos/components/listing/time-rail/rail-scale'
import {
	RAIL_HIDE_VIEWPORTS,
	RAIL_SHOW_VIEWPORTS,
	TimeRail,
} from '@/features/photos/components/listing/time-rail/time-rail'
import type {Landing} from '@/features/photos/components/listing/time-rail/use-landing'
import {useSeek} from '@/features/photos/components/listing/time-rail/use-seek'
import {
	anchoredScrollTop,
	blend,
	columnRange,
	columnValue,
	defaultFocalY,
	findAnchor,
	firstItemBelow,
	FOOTER_HEIGHT,
	gridLayout,
	groupItems,
	HEADER_HEIGHT,
	headerGrouping,
	headersIn,
	itemAt,
	itemsInRect,
	layoutAt,
	LOADER_HEIGHT,
	rectOf,
	sectionAt,
	tileBounds,
	tileGap,
	tileRadius,
	tileRect,
	tileSizeFor,
	visibleItems,
	type Anchor,
	type Header,
	type Layout,
	type Zoom,
} from '@/features/photos/components/listing/timeline-rows'
import {ZoomGesture} from '@/features/photos/components/listing/zoom-gesture'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {monthTitle} from '@/features/photos/components/timeline-cards/card-text'
import {usePhotosView} from '@/features/photos/components/view-context'
import type {Item, ItemFilter, ThumbSize} from '@/features/photos/hooks/use-items'
import {useLibrarySummary} from '@/features/photos/hooks/use-library'
import type {SearchMoment} from '@/features/search/types'
import {useContainerSize} from '@/hooks/use-container-size'
import {useIsMobile} from '@/hooks/use-is-mobile'
import {marqueeBoxClass, useMarquee} from '@/hooks/use-marquee'
import {useSwipeSelect} from '@/hooks/use-swipe-select'
import {useDockClearance} from '@/modules/desktop/dock'
import {useWindowActiveCheck} from '@/modules/window-manager/use-window-active'
import {formatNumberI18n} from '@/utils/number'

const NONE: ReadonlySet<string> = new Set()
// What a list that has only just appeared replaced: any item at all
const ANYTHING = {has: () => true}

// Rendered beyond the viewport on each side: a few rows, up to a viewport's
// worth. Rows of big tiles get the pixels; at the small end a row holds
// dozens of tiles, and a few rows are plenty of slack against pop-in without
// mounting hundreds of tiles nobody sees.
// The canvas draws a band instead, and a generous one, because between
// redraws the band scrolls with the content on the compositor for nothing.
const OVERSCAN_ROWS = 4
const OVERSCAN_MAX_PX = 600
const overscanFor = ({layout, height, gpu}: {layout: Layout; height: number; gpu: boolean}) =>
	gpu ? height * GPU_OVERSCAN : Math.min(OVERSCAN_MAX_PX, OVERSCAN_ROWS * (layout.tile + layout.gap))
// Ask for the next page while the render window is within this many viewports of the end
const LOAD_AHEAD_VIEWPORTS = 2
// Reflows closer together than this are one gesture (a drag, a pinch, a run
// of clicks): the same tile stays anchored through all of them
const GESTURE_MS = 600
// … and within a gesture they come no closer together than this
const REFLOW_MIN_MS = 90
// A tile entering the window flies in from its previous place unless that is
// further away than this many viewports — then it just appears
const MAX_FLIGHT_VIEWPORTS = 1.5
// For this long after the commit that carries the grid up over the GPU seam,
// tiles show their photographs the moment they load instead of fading in from
// tint: the canvas was just drawing the same 192s, so the loads are cache
// hits, and pixels that were on screen a breath ago must not flash back
// through their colour on the way in. Long enough for a bandful of cache
// reads on a slow disk; a load past it is a genuine arrival and fades.
const SEAM_WARM_MS = 1500
// Scrolling faster than this many viewports a second is flying: a tile is on
// screen for less time than its photograph takes to arrive, so nothing new
// is asked for until the grid has gone this long without flying. It takes
// two such movements this close together to count — a fling, a scrub along
// the rail — because one on its own is a jump, and what it lands on should
// start loading at once.
const FLYING_VIEWPORTS = 4
const FLYING_WITHIN_MS = 100
const LANDED_MS = 120
// How long a grid opening on a month waits for the list it was handed to
// become the one it has, before opening on whatever it does have
const ARRIVE_MS = 2000

// What a grid is laid out as, as far as a scroll position in it goes: the
// same list in the same columns at the same height is the same place for the
// same scrollTop. For a grid come back to (see `arriveAt`).
const shapeOf = (layout: Layout, viewport: number) =>
	[
		layout.before ?? '',
		layout.items.length,
		layout.items[0]?.id ?? '',
		layout.columns,
		layout.tile,
		layout.total,
		viewport,
	].join(':')

// What the DOM shows: a layout, the rows mounted from it and the scroll
// position it was committed at. Adopted whole (see below), never piecemeal.
type View = {
	layout: Layout
	width: number
	height: number
	// The run of items mounted from it — items are ordered and a section's
	// rows are uniform, so a window is always an index range
	items: {start: number; end: number}
	scrollTop: number
	// Whether adopting this view over the previous one should be animated
	animate: boolean
	// Whether the tiles are drawn by the canvas rather than by elements
	gpu: boolean
	// Until when a tile's photograph is shown without its fade-in (see
	// SEAM_WARM_MS): set by the commit that crosses up over the seam, zero
	// everywhere else. An absolute time, so it expires on its own however
	// long the view is scrolled without a reflow.
	warmUntil: number
}

type Slot = {index: number; item: Item; x: number; y: number; size: number}

// Virtualized, date-grouped grid with spring-animated reflows. Fills its
// surface edge to edge; the top `frame.inset` px are under the actions bar
// floating over it, which tiles start below and, scrolling up, dissolve
// into from `frame.fadeFrom` on.
//
// Every group opens with a header row. The group at the top of the grid is
// the "current" section: its title is shown by the actions bar (see
// PhotosView.section) — in the row the grid scrolls under, where a sticky
// header would pin if the fade didn't hide it — and its own header row is
// left empty, sitting in the faded band just under the bar. Tiles live in
// one flat layer keyed by item, so a tile keeps its element (and its decoded
// image) when it moves to another row or group. Only what intersects the
// viewport (plus overscan) is mounted; the rest is arithmetic over the row
// offsets, so libraries of any size cost the same to scroll.
//
// When the layout changes — zoom slider, timeline grouping, a deleted item, a
// resize — the tile under the eye is kept where it is by adjusting scrollTop,
// and every mounted tile and header springs from where it was to where it
// now belongs (`ReflowMotion`). Positions are pure functions of the layout,
// so this never measures the DOM.
//
// Below the smallest tile elements can sensibly draw — a range the app has
// never offered, because ten thousand `<button>`s is not a tuning problem —
// the tiles become one WebGL2 canvas instead (see gpu/), and the zoom becomes
// continuous: the grid draws the blend of the layouts either side of a
// fractional column count on every frame, so a photo slides from the end of
// one row to the start of the next under your fingers. Headers, the loader
// and the marquee stay elements over it, hit testing stays arithmetic over
// the layout, and if the device has no WebGL2 the seam is simply the floor
// and this is the grid that has always shipped.
//
// Selection (see PhotosSelectionProvider) is picked here: a click on a
// tile's circle, or on any tile while selecting, toggles it; shift extends
// from the last one toggled; a mouse drag over the grid draws a box
// (useMarquee), and a finger swiped sideways across it in selection mode, or
// held on a tile for a moment and then moved any way, selects the run it
// covers (useSwipeSelect); ⌘A takes everything in the view
// and Escape leaves.
export function TimelineGrid({
	items,
	total,
	filter,
	hasMore,
	before,
	loadMore,
	frame,
	inDeleted,
	inHidden = false,
	header,
	footer,
	ranked,
	tileSize: fixedTileSize,
	headersFollowZoom = false,
	arriveAt,
	arriveBy,
	onReady,
}: {
	items: Item[]
	// The filter's full match count, beyond the pages loaded so far — what
	// decides whether the listing is long enough to earn the time rail
	total?: number
	// The filter this list was asked with: the rail's seek pages the same
	// query, and the whole-library filter is the one the calendar describes
	filter: ItemFilter
	hasMore: boolean
	// The items are the list's tail from this moment back, put on screen by
	// the rail's seek (see use-seek.ts): the timeline has more above them
	before?: number
	loadMore: () => void
	frame: Frame
	inDeleted: boolean
	inHidden?: boolean
	// Something above the first row, which scrolls with it: `frame.inset` has
	// its height in it already. A list that changes because of what was done
	// in it (`chose` is then another value) is seen from there: the grid stays
	// scrolled where it is rather than keeping a tile under the eye, or what
	// was just pressed would move away from under the pointer.
	header?: {node: ReactNode; height: number; chose?: unknown}
	// A quiet status line after the last row, once every page is loaded —
	// the layout reserves its band (see FOOTER_HEIGHT)
	footer?: ReactNode
	// The list is a search's results in order of relevance, not a timeline:
	// one section under this title (shown by the bar, like any section's), no
	// date headers and no time rail — there is no calendar to index. `moments`
	// are the results that matched at a point in a video, by item id: their
	// tiles say when, show the video as it is then, and open there. `answer`
	// names the search they answer: another one's results are read from the top.
	// `loadAll` pages them to their end, for Select all (see Listing.loadAll).
	ranked?: {
		title: string
		moments: ReadonlyMap<string, SearchMoment>
		answer?: string
		loadAll?: () => Promise<string[] | null>
	}
	// A fixed tile size, for a list beside something else: tiles of that
	// size, which a pinch leaves alone, and no time rail down its narrow edge
	tileSize?: number
	// The Library's own page: its date headers follow the zoom (see
	// headerGrouping), since its bar's Years / Months / Days are its levels
	// and not what its grid is grouped by
	headersFollowZoom?: boolean
	// The grid opens on this month, however far down the timeline it is: its
	// first paint is the month (`fraction` of the way through it), never the
	// top of the list on the way there. For the Library's Days come to from a
	// year's or a month's card (see timeline-cards/level-stage.tsx). Read once,
	// as the grid mounts.
	// (`exact`: where it was scrolled to when it was last left on that month,
	// and what it was laid out as then; it opens there again if it still is)
	arriveAt?: {month: MonthKey; fraction?: number; exact?: {scrollTop: number; shape: string}}
	// … and is itself arriving on screen until then (performance.now()): its
	// photographs that load by then are shown at once (see ThumbnailQueue)
	arriveBy?: number
	// The grid has its first rows on screen, where it was to open
	onReady?: () => void
}) {
	const {inset, handoff} = frame
	const {t, i18n} = useTranslation()
	const isMobile = useIsMobile()
	// The index a long scroll gets: the time rail, or on a phone's touch
	// screen the scrubber under the thumb (see DateScrubber)
	const isTouch = useIsTouchDevice()
	const touchScrub = isMobile && isTouch
	const reduceMotion = useReducedMotion() ?? false
	const {
		zoom,
		tileSize: preferredTileSize,
		setTileSize,
		setGrid,
		setSection,
		pageSize,
		tail,
		levels: {travel},
	} = usePhotosView()
	const fixed = fixedTileSize !== undefined
	const tileSize = fixedTileSize ?? preferredTileSize
	const selection = usePhotosSelection()
	const scrollerRef = useRef<HTMLDivElement>(null)
	const contentRef = useRef<HTMLDivElement>(null)
	const layerRef = useRef<HTMLDivElement>(null)
	const canvasRef = useRef<TileCanvasHandle>(null)
	// The canvas has no :hover of its own
	const hoveredRef = useRef<string | undefined>(undefined)
	const {width, height} = useContainerSize(scrollerRef)
	// Trailing room for the last row to scroll clear of the dock the grid runs beneath
	const endSpacer = useDockClearance()
	// `columns` is the only zoom state and it is a float; see the Zoom section
	const [gesture] = useState(() => new ZoomGesture())
	// Who follows it live — the zoom slider's thumb — notified from the frame
	// loop, since a gesture is a run of frames rather than renders (see
	// GridHandle.liveColumns)
	const [zoomListeners] = useState(() => new Set<() => void>())

	// How far out this device can draw. Above `bounds.min` the grid is elements
	// and is exactly what has always shipped; below it — territory the app has
	// never offered — a single WebGL2 canvas takes over, and how far below is
	// a property of the atlas that device can hold, not a constant.
	const dpr = useDevicePixelRatio()
	const bounds = tileBounds(isMobile)
	const limits = webgl2Limits()
	const [gpuFailed, setGpuFailed] = useState(false)
	// The layers the atlas asks for follow the viewport, and a window being
	// dragged crosses their thresholds; rebuilding the canvas at each — a new
	// context, and every thumbnail in the band fetched again — is not worth
	// the texture memory, so a layer once given is kept
	const layersRef = useRef(0)
	const plan = useMemo(() => {
		const planned = limits && !gpuFailed ? atlasPlan({width, height}, dpr, limits, bounds) : null
		if (!planned) return null
		layersRef.current = Math.max(layersRef.current, planned.layers)
		return layersRef.current === planned.layers ? planned : {...planned, layers: layersRef.current}
	}, [limits, gpuFailed, width, height, dpr, bounds])
	const floor = plan?.floor ?? bounds.min

	const {columns, tile, gap} = useMemo(
		() => gridLayout(width, tileSize, isMobile, floor),
		[width, tileSize, isMobile, floor],
	)
	const gpu = plan !== null && tile < bounds.min
	// Below the seam a day header is taller than two rows of tiles and there
	// are tens of thousands of them: the grouping is years, full stop. It is
	// derived rather than stored, so the user's own choice is untouched and
	// comes back the moment they come back up.
	// The Library's own grid is one of its three levels, and the bar's Years /
	// Months / Days choose between them, so what its headers are grouped by
	// follows the zoom instead (see headerGrouping). So are the results of a
	// search of the Library that keeps their dates (not a ranked one): the bar
	// steps its three words aside for a search, and has no say there either.
	const isRanked = ranked !== undefined
	const wholeLibrary = useMemo(() => isWholeLibrary(filter), [filter])
	// (The Library itself, unsearched: the level its cards give way to)
	const isLibrary = wholeLibrary && !isRanked && !fixed
	const grouping: Zoom = gpu
		? 'years'
		: headersFollowZoom && !isRanked && !fixed
			? headerGrouping(columns, width, isMobile)
			: zoom
	// Grouping depends on the list and not on the column count, so it survives
	// every zoom stop; the layout below is a running sum over its sections
	const hasFooter = footer !== undefined
	const rankedTitle = ranked?.title
	const timeline = useMemo(
		() =>
			groupItems({
				items,
				zoom: grouping,
				hasMore,
				before,
				language: i18n.language,
				footer: hasFooter,
				ranked: rankedTitle,
			}),
		[items, grouping, hasMore, before, i18n.language, hasFooter, rankedTitle],
	)
	// The first row is the current section's (empty) header: it sits in the
	// faded band under the bar, so tiles start at the inset itself
	const natural = useMemo(
		() => layoutAt(timeline, columns, tile, gap, Math.max(0, inset - HEADER_HEIGHT)),
		[timeline, columns, tile, gap, inset],
	)
	// The end of the timeline, put on screen by a jump (see use-seek.ts), when
	// it is too short to fill the window: it stands where it will once the rest
	// of the list is joined above it, which is at the window's foot. Laid out
	// from the top it was moved down there at the join, a moment after it
	// appeared. (Any other list is the layout above itself, the same object
	// whatever the window's height: a new one each time the height changed had
	// every grid write its scroll position again, which ends a scroll that is
	// still gliding.)
	const layout = useMemo(() => {
		const short = height - (natural.total + endSpacer)
		if (before === undefined || hasMore || height === 0 || short <= 0) return natural
		return layoutAt(timeline, columns, tile, gap, Math.max(0, inset - HEADER_HEIGHT) + short)
	}, [natural, timeline, columns, tile, gap, inset, before, hasMore, height, endSpacer])

	// ── The time rail ──
	//
	// Only listings long enough that scrolling is work get one (measured in
	// viewports, below), and it replaces the scrollbar on that edge rather
	// than fighting it for the pixels. A phone's is the date scrubber — the
	// scroll indicator made something to hold — on the same gate, scale and
	// seek. Its domain is the library calendar when
	// this listing is the whole library — exact to the month before a single
	// page beyond the first has loaded — and otherwise the loaded months plus
	// a tail estimated from what remains, refining as pages land. Those are
	// the months loaded from the top: while a seek has the list's tail on
	// screen instead, the rail keeps the domain it had.
	const {data: librarySummary, isError: summaryFailed} = useLibrarySummary()
	// A deferred adoption re-runs the adoption effect through `attempt`: its
	// other inputs are unchanged by then, so without it the layout would be
	// dropped (the grid stayed one gutter narrower than its scroller at startup)
	const [attempt, retry] = useReducer((n: number) => n + 1, 0)
	const [thumbnailQueue] = useState(() => {
		const queue = new ThumbnailQueue()
		queue.arriveBy = arriveBy ?? 0
		return queue
	})
	const thumbnailsIdle = useCallback(() => thumbnailQueue.idle(), [thumbnailQueue])
	const seek = useSeek({filter, pageSize, scrollerRef, idle: thumbnailsIdle})
	// A list the seek is putting on screen, and where to land on it (see Landing)
	const landingRef = useRef<Landing | null>(null)
	// ── Arriving on a month ──
	//
	// A grid told to open on a month (`arriveAt`) goes there the way the rail
	// jumps to one, and by nothing else: the seek is asked for the month, and
	// what it hands back (the list from the top when that holds the month, the
	// month's own stretch of the timeline when it does not) is given the same
	// landing a jump gives it. The one difference is that nothing is on screen
	// yet, so nothing is put there until the month is: the grid adopts no list
	// (see the adoption below, which this holds) until the one it is to land on
	// is the one it has. A seek that comes to nothing, a request that failed,
	// lets the grid open where it would have: at the top.
	const [arrival] = useState(arriveAt)
	const arriving = useRef<'waiting' | 'landing' | 'done'>(arrival ? 'waiting' : 'done')
	const pagingRef = useRef({hasMore, loadMore})
	pagingRef.current = {hasMore, loadMore}
	const seekStartRef = useRef(seek.start)
	seekStartRef.current = seek.start
	const arriveTimer = useRef(0)
	useEffect(() => () => window.clearTimeout(arriveTimer.current), [])
	const windowRef = useRef({inset, endSpacer})
	windowRef.current = {inset, endSpacer}
	// Before the adoption effect below, so a month the list already holds is
	// landed on by the very first one. Asked again when the effect runs again
	// with the arrival still awaited: Strict Mode unmounts every effect once,
	// and the seek abandons its jump when it is (see useSeek).
	useLayoutEffect(() => {
		if (!arrival || arriving.current !== 'waiting') return
		const {month, fraction = 0, exact} = arrival
		seekStartRef.current(month, ({first, show}) => {
			arriving.current = 'landing'
			// (As a jump's landing does, it gives up on a list that never comes)
			window.clearTimeout(arriveTimer.current)
			arriveTimer.current = window.setTimeout(() => {
				if (arriving.current !== 'landing') return
				// (The landing is kept: a list that does come, late, is still landed on)
				arriving.current = 'done'
				retry()
			}, ARRIVE_MS)
			landingRef.current = {
				first,
				top: ({layout, height: viewport}) => {
					const {inset, endSpacer: trailing} = windowRef.current
					const where = {inset, viewport, trailing, handoff: handoffRef.current}
					// Laid out exactly as it was when it was left: exactly where it was
					if (exact && shapeOf(layout, viewport) === exact.shape) return exact.scrollTop
					// The newest month of all opens at the top, as the timeline does
					const {start, end} = monthRange(layout.items, month)
					const atStart = Math.floor(Math.min(1, Math.max(0, fraction)) * (end - start)) === 0
					if (layout.before === undefined && start === 0 && end > 0 && atStart) return 0
					// Any other with its title handed to the bar: the bar names the
					// month that was asked for, and its newest row comes first
					return (
						scrollNamingMonth(layout, month, fraction, where) ?? scrollForTime(layout, monthStartUtc(month + 1), where)
					)
				},
			}
			show()
			retry()
		})
	}, [arrival])
	const seekTarget = seek.target
	const sawSeek = useRef(false)
	useEffect(() => {
		if (seekTarget !== null) sawSeek.current = true
		else if (sawSeek.current && arriving.current === 'waiting') {
			arriving.current = 'done'
			retry()
		}
	}, [seekTarget])
	// ── Whose photos ──
	//
	// A timeline narrowed to its owner's photos, or widened again to what
	// others share into it (see useOnlyMine), changes under the grid: the same
	// timeline with some photographs taken out of it, or put back in. It stays
	// where it is in time. At its top it stays at its top, and the newest of
	// what arrived comes in above. Anywhere else the photograph under the eye
	// is held where it is, as through any reflow, or the one taken next when it
	// was one of those that left. And when the list that arrives does not reach
	// that far down (it has the pages it has been scrolled through, which is
	// not how far the other was), the stretch from the top row on is asked for
	// the way the rail asks for a month, and nothing moves until it is here:
	// the grid keeps the list it had, then lands on that one in a single paint.
	const mine = filter.mine === true
	const adoptedMine = useRef(mine)
	const reowning = useRef<{phase: 'seeking' | 'landing'; month: MonthKey} | null>(null)
	const reownTimer = useRef(0)
	useEffect(() => () => window.clearTimeout(reownTimer.current), [])
	// A jump still awaited was to a month of the list before
	const seekCancel = seek.cancel
	useLayoutEffect(() => seekCancel, [mine, seekCancel])
	// The stretch asked for never came (the request failed), or another jump
	// took its place: the grid goes on with the list it has
	useEffect(() => {
		const current = reowning.current
		if (current?.phase !== 'seeking' || seekTarget === current.month) return
		reowning.current = null
		retry()
	}, [seekTarget])
	const [fromTop, setFromTop] = useState(items)
	if (before === undefined && fromTop !== items) setFromTop(items)
	const loadedMonths = useMemo(() => (isRanked ? [] : monthsFromItems(fromTop)), [fromTop, isRanked])
	const railBuckets = useMemo(
		() =>
			railDomain({
				loaded: loadedMonths,
				calendar: wholeLibrary ? librarySummary?.months : undefined,
				shape: librarySummary?.months,
				total,
			}),
		[loadedMonths, wholeLibrary, librarySummary, total],
	)
	// How long the whole timeline is, in viewports of scrolling: the loaded
	// layout's height extrapolated over the filter's total — rows are uniform,
	// so height scales with the item count. This is what the rail's threshold
	// actually means (see RAIL_SHOW_VIEWPORTS), and it makes the gate follow
	// the zoom and the window on its own.
	const railViewports = useMemo(() => {
		if (height === 0 || items.length === 0) return 0
		return (layout.total * ((total ?? items.length) / items.length)) / height
	}, [layout, total, items.length, height])
	const [showRail, setShowRail] = useState(false)
	useEffect(() => {
		// No span floor: a short domain changes what the rail labels (months,
		// days in the pill), never whether a long scroll gets an index. The
		// rail does hold off until the summary has answered: its first frame
		// should carry the real domain, not a density guess that reformats a
		// beat later — a slightly later fade-in over a visible snap.
		const domainReady = librarySummary !== undefined || summaryFailed
		// A phone-sized window with a mouse has neither: the rail is the
		// desktop's, the scrubber is for a thumb, and the scrollbar is a mouse's
		// own index (which the rail would hide). A grid of fixed tiles (a list
		// beside the map) has neither down its narrow edge, and a ranked search's
		// results have no dates to scrub through.
		const eligible = !isRanked && (!isMobile || touchScrub) && !fixed && domainReady && railBuckets.length > 0
		setShowRail((on) =>
			on ? eligible && railViewports > RAIL_HIDE_VIEWPORTS : eligible && railViewports >= RAIL_SHOW_VIEWPORTS,
		)
	}, [isRanked, isMobile, touchScrub, fixed, librarySummary, summaryFailed, railBuckets, railViewports])

	// The committed view. A new layout is adopted here, before paint, together
	// with the scroll position that keeps the focal tile still and the row
	// window for that position — so a single commit takes the DOM from the old
	// view to the new one. The render in between shows the old view unchanged.
	const [view, setView] = useState<View | null>(null)
	// … and the latest one, for the scroll listener
	const viewRef = useRef(view)
	useLayoutEffect(() => {
		viewRef.current = view
	}, [view])
	// Where the eye is in the Library's grid, for the level it is left for to
	// open on the same time: the month the bar is naming, and how far through
	// it the row under the bar is (so coming back finds that row again)
	useEffect(() => {
		if (!isLibrary) return
		const focus = () => {
			const current = viewRef.current
			const scroller = scrollerRef.current
			// A grid still waiting for the month it was opened on has the eye on
			// that month already: it is what the bar names (see `awaited`). Left
			// for another level before its photos came, on a slow link, it is left
			// from there, and not from nowhere, which opened the next at its top.
			if (!current || !scroller) return arrival && {month: arrival.month, fraction: arrival.fraction}
			const where = {inset: windowRef.current.inset, handoff: handoffRef.current}
			const month = monthNamedAt(current.layout, scroller.scrollTop, where)
			if (month === undefined) return undefined
			const {start, end} = monthRange(current.layout.items, month)
			const first = firstItemBelow(current.layout, scroller.scrollTop + where.inset)
			const index = Math.min(end - 1, Math.max(start, first))
			return {
				month,
				fraction: (index - start + 0.5) / Math.max(1, end - start),
				exact: {scrollTop: scroller.scrollTop, shape: shapeOf(current.layout, scroller.clientHeight)},
			}
		}
		travel.focus = focus
		return () => {
			if (travel.focus === focus) travel.focus = null
		}
	}, [isLibrary, travel, arrival])
	// The section at the top of the grid: the last one whose header has
	// reached the hand-off — where its title sits exactly where the bar's
	// does, so the title seems to arrive and stay — or the first until any has
	const [current, setCurrent] = useState<Header | null>(null)
	const handoffRef = useRef(handoff)
	useLayoutEffect(() => {
		handoffRef.current = handoff
	}, [handoff])
	const trackSection = (layout: Layout, scrollTop: number) => {
		const next = sectionAt(layout, scrollTop + handoffRef.current) ?? null
		setCurrent((prev) => (prev?.key === next?.key && prev?.title === next?.title ? prev : next))
	}
	// Published before paint, so the bar shows the title in the same frame the
	// grid appears. A grid opening on a month names that month until it has
	// sections of its own to name: the month was asked for, and the bar says so
	// at once, while its photos are still on their way.
	const awaited = arrival && view === null ? monthTitle(arrival.month, i18n.language) : null
	useLayoutEffect(() => {
		setSection(current?.title ?? awaited)
	}, [current, awaited, setSection])
	useEffect(() => () => setSection(null), [setSection])
	// Where to zoom about, in viewport px, when the pointer set it (wheel/pinch)
	const focalRef = useRef<{x: number; y: number} | null>(null)
	// … and where the eye last was, which is what pixels fill outward from.
	// Unlike the focal point above it is not consumed by a reflow: after a
	// pinch settles, the wave of arriving photographs should still start where
	// the fingers were.
	const eyeRef = useRef<{x: number; y: number} | null>(null)
	// Where the grid is scrolled to and whether it is flying (see
	// FLYING_VIEWPORTS), kept from its scroll events: the thumbnail queue asks
	// in the middle of commits and image loads, where reading the scroller
	// itself would force a layout each time
	const scrolled = useRef({top: 0, at: 0, far: false, flying: false, landing: 0})
	useLayoutEffect(() => {
		thumbnailQueue.visible = () => {
			const current = viewRef.current
			if (scrolled.current.flying) return null
			if (!current) return {start: 0, end: Infinity}
			return visibleItems(current.layout, scrolled.current.top, current.height, 0)
		}
	}, [thumbnailQueue])
	useEffect(() => {
		const state = scrolled.current
		return () => clearTimeout(state.landing)
	}, [])
	// One movement of the grid: a scroll, or (`jumped`) a list from somewhere
	// else on the timeline landing under it
	const noteMove = useCallback(
		(top: number, jumped = false) => {
			const was = scrolled.current
			const now = performance.now()
			const elapsed = now - was.at
			const reach = (FLYING_VIEWPORTS * (viewRef.current?.height ?? 0) * Math.min(1000, elapsed)) / 1000
			const far = jumped || Math.abs(top - was.top) > reach
			if (far && was.far && elapsed < FLYING_WITHIN_MS) {
				was.flying = true
				clearTimeout(was.landing)
				was.landing = window.setTimeout(() => {
					was.flying = false
					thumbnailQueue.resume()
				}, LANDED_MS)
			}
			was.far = far
			was.top = top
			was.at = now
		},
		[thumbnailQueue],
	)
	// The tile the last reflow kept still, reused while reflows keep coming so
	// one tile stays put through a whole gesture instead of drifting stop by stop
	const anchorRef = useRef<Anchor | null>(null)
	const adoptedAt = useRef(0)
	// Whether the list last adopted was a jump's tail (and from when)
	const adoptedTail = useRef(before)
	// The last blend the canvas drew, so tiles coming back to the DOM at the
	// seam fly from where the pixels actually were rather than from the stop
	// the gesture started at, several column counts away
	const drawnLayout = useRef<Layout | null>(null)
	// Reflows are paced: a flick across the slider crosses many stops in a few
	// frames, and every stop re-rasterizes each tile at its new size. Adopting
	// the latest layout after a short beat instead lets the springs blend two
	// or three reflows into one continuous motion — and keeps the frames (see
	// `attempt`, which is how a deferred adoption comes round again).
	const answer = ranked?.answer
	const adoptedAnswer = useRef(answer)
	const chose = header?.chose
	const adoptedChoice = useRef(chose)
	// … and what the list last adopted was grouped by
	const adoptedGrouping = useRef(grouping)
	useLayoutEffect(() => {
		if (width === 0 || height === 0) return
		if (view && view.layout === layout && view.height === height) return
		// While a gesture owns the canvas its frame loop is writing the
		// geometry; a layout arriving now (a page landing) waits for the frame
		// the gesture rests on, which always commits and so runs this again.
		// Unless the layout has left canvas territory: a gesture climbing past
		// the seam hands over to the DOM mid-flight, seeded from the last blend
		// the canvas drew — holding that commit back left the grid frozen on a
		// stale frame for the rest of the drag.
		if (view?.gpu && gesture.live && gpu) return
		// A grid opening on a month puts nothing on screen until the list it is
		// to land on is the one it has (see "Arriving on a month")
		if (arriving.current === 'waiting') return
		if (arriving.current === 'landing') {
			const waited = landingRef.current
			if (waited && waited.first !== undefined && layout.items[0]?.id !== waited.first) return
			// … and reaches far enough below the month to open on it. The list
			// from the top can end a row into the month (a jump made earlier paged
			// it that far, or the scrolling did): it holds the month, but opened as
			// it is the window would come to rest short of it, on the month above,
			// which the bar would then name. Its next page is asked for, and this
			// is run again when it comes.
			const {hasMore: more, loadMore: load} = pagingRef.current
			const top = more && arrival ? waited?.top({layout, height}) : undefined
			const where = {inset: windowRef.current.inset, handoff: handoffRef.current}
			if (top !== undefined && monthNamedAt(layout, top, where) !== arrival?.month) {
				load()
				return
			}
			arriving.current = 'done'
		}
		// … and one whose list changed whose photos it shows, nothing until the
		// stretch that keeps it where it was is the one it has (see "Whose photos")
		if (reowning.current?.phase === 'seeking') return
		if (reowning.current?.phase === 'landing') {
			const waited = landingRef.current
			if (waited && waited.first !== undefined && layout.items[0]?.id !== waited.first) return
			reowning.current = null
		}
		const now = performance.now()
		const sinceLast = now - adoptedAt.current
		// Pacing exists because a DOM reflow re-rasterizes every <img>; the
		// canvas has nothing to re-rasterize, so a zoom below the seam commits
		// as fast as it comes. A window being dragged is different: it is a
		// storm of resizes whatever the renderer, and adopting every one of
		// them the moment it arrives puts React tens of commits deep before the
		// drag is over — which it eventually refuses to do.
		const resized = view !== null && (view.width !== width || view.height !== height)
		if (view && (!gpu || resized) && sinceLast < REFLOW_MIN_MS) {
			const timer = setTimeout(retry, REFLOW_MIN_MS - sinceLast)
			return () => clearTimeout(timer)
		}
		const current = scrollerRef.current?.scrollTop ?? 0
		const focal = focalRef.current ?? {y: defaultFocalY(current, height)}
		focalRef.current = null
		const last = anchorRef.current
		// The gesture's anchor holds only while it still says what is on
		// screen. Anything that moved the scroll since it was taken — the
		// user's own scrolling, a landing from the rail, which splices page
		// after page well inside the gesture's window — left it pointing at
		// where the grid was, and a page landing now (the load-ahead under a
		// fresh landing, the next page of a fast scroll) would put the grid
		// back there: the jump back to the top. A pinch moves the anchor with
		// its scroll, and a zoom takes a fresh one as it starts, so neither
		// loses it. Within 2px, for scroll positions the browser rounds to
		// device pixels.
		const reference = drawnLayout.current ?? view?.layout
		const lastAt = last && reference ? anchoredScrollTop(reference, last) : undefined
		const onScreen = lastAt !== undefined && Math.abs(lastAt - current) < 2
		const inGesture =
			last !== null && onScreen && sinceLast < GESTURE_MS && view?.width === width && layout.indexOf.has(last.id)
		// A list the rail's seek put on screen comes with its own place: there
		// is no tile to keep still between one stretch of the timeline and
		// another
		const landing = landingRef.current
		const lands = landing !== null && (landing.first === undefined || layout.items[0]?.id === landing.first)
		if (lands) landingRef.current = null
		const landed = lands ? landing.top({layout, height}) : undefined
		if (lands) noteMove(landed ?? current, true)
		// A jump's stretch of the timeline being joined to the rest (see
		// use-seek.ts): its first tile — what the jump landed on, or the picture
		// a lightbox was opened on by its link — is the one that stays where it
		// is, while it is on screen. When the stretch began part-way through a
		// month, the rows after it reflow as the rest of the month arrives ahead
		// of it, and the tile at the focal point can come down a row, taking the
		// first one up and out of view: the lightbox then closed onto a tile the
		// grid had just moved off screen.
		const joined = adoptedTail.current !== undefined && before === undefined
		adoptedTail.current = before
		const head = joined && view ? view.layout.items[0] : undefined
		const headTop = head && view ? rectOf(view.layout, 0).y - current : undefined
		const headAnchor =
			head && headTop !== undefined && headTop >= 0 && headTop < height && layout.indexOf.has(head.id)
				? {id: head.id, top: headTop}
				: undefined
		// Another search's answer is another list in the same grid (the tiles
		// it shares keep their pixels): it is read from its best match down,
		// not from wherever the last one had been scrolled to. Nothing is held
		// under the eye, and nothing flies the length of the jump.
		const fresh = adoptedAnswer.current !== answer
		adoptedAnswer.current = answer
		// A list changed from its header (see `header.chose`) stays where it is scrolled
		const chosen = adoptedChoice.current !== chose
		adoptedChoice.current = chose
		// A list at its top stays there when the window changes width. The
		// tile kept for it would be the middle one of the first row, which in
		// a narrower window with fewer columns (a phone's, come to from a
		// tablet's or a desktop's) is in a row further down: held where it
		// was, it left the list scrolled by a row, the first one under the bar.
		// And when it is grouped another way: the same tile, kept where it was
		// under headers it did not have before, left the newest photos scrolled
		// up under the bar.
		const regrouped = adoptedGrouping.current !== grouping
		adoptedGrouping.current = grouping
		// And when it is of other people's photos too, or no longer is: what
		// came in above the first row is the newest of the list, not something
		// to be left scrolled past (see "Whose photos")
		const reowned = adoptedMine.current !== mine
		adoptedMine.current = mine
		const atTop = view !== null && (view.width !== width || regrouped || reowned) && current <= 0
		let kept =
			fresh || landed !== undefined || atTop || chosen
				? undefined
				: inGesture
					? last
					: (headAnchor ?? (view ? findAnchor(view.layout, current, focal) : undefined))
		// The photograph under the eye is not in the list that arrived (see
		// "Whose photos"): it was someone else's, or the list stops short of it
		const left = reowned && view && kept && !isRanked ? view.layout.indexOf.get(kept.id) : undefined
		if (view && kept && left !== undefined && !layout.indexOf.has(kept.id)) {
			const next = firstIndexBefore(layout.items, view.layout.items[left]!.takenAt + 1)
			const row = findAnchor(view.layout, current, {x: 0, y: windowRef.current.inset})
			const first = row && view.layout.items[view.layout.indexOf.get(row.id)!]
			if (next < layout.items.length || !pagingRef.current.hasMore || !row || !first) {
				// The one taken next stands where it stood
				const stand = layout.items[Math.min(next, layout.items.length - 1)]
				kept = stand && {id: stand.id, top: kept.top}
			} else {
				// From the top row on: a stretch of the timeline starts a row of its
				// own, so that row is the one that can stay exactly where it is
				const from = first.takenAt + 1
				const month = monthKeyOf(first.takenAt)
				reowning.current = {phase: 'seeking', month}
				window.clearTimeout(reownTimer.current)
				reownTimer.current = window.setTimeout(() => {
					if (reowning.current === null) return
					// (The landing is kept: a list that does come, late, is still landed on)
					reowning.current = null
					retry()
				}, ARRIVE_MS)
				seekStartRef.current(
					month,
					({first: head, show}) => {
						if (reowning.current?.phase !== 'seeking') return
						reowning.current = {phase: 'landing', month}
						landingRef.current = {
							first: head,
							top: ({layout: landed}) => {
								if (landed.items.length === 0) return undefined
								const index = Math.min(landed.items.length - 1, firstIndexBefore(landed.items, from))
								return rectOf(landed, index).y - row.top
							},
						}
						show()
						retry()
					},
					{before: from},
				)
				return
			}
		}
		// The room kept under the bar is not the list's: when it changes (a
		// window widened into the desktop layout, a tablet turned on its side)
		// what is kept still moves down or up with it. Held where it was, a
		// list at its top came out scrolled by the difference, its first row
		// under the bar's title and the view line.
		const lower = view ? (layout.tops[0] ?? 0) - (view.layout.tops[0] ?? 0) : 0
		const anchor = kept && lower !== 0 ? {id: kept.id, top: kept.top + lower} : kept
		const anchored = anchor && anchoredScrollTop(layout, anchor)
		const scrollTop = fresh
			? 0
			: Math.max(0, Math.min(landed ?? anchored ?? current, layout.total + endSpacer - height))
		// Remember where the anchor actually ended up: the clamp may have moved it
		anchorRef.current =
			anchor && anchored !== undefined ? {id: anchor.id, top: anchored + anchor.top - scrollTop} : null
		adoptedAt.current = now
		trackSection(layout, scrollTop)
		setView({
			layout,
			width,
			height,
			items: visibleItems(layout, scrollTop, height, overscanFor({layout, height, gpu})),
			scrollTop,
			animate: view !== null && view.width === width && !reduceMotion && !lands && !(fresh && current > 0),
			gpu,
			warmUntil: view?.gpu && !gpu ? now + SEAM_WARM_MS : 0,
		})
	}, [layout, width, height, endSpacer, view, reduceMotion, gpu, attempt, noteMove, before, answer, chose, grouping])

	// Scrolling only moves the row window (and the current section); the
	// geometry is untouched
	const onScroll = useCallback(() => {
		// A live gesture on the canvas writes scrollTop itself, in the same
		// frame it draws: the committed view must not chase it. Above the seam
		// the gesture only ever asks React for a stop, and a scroll under its
		// settle is a scroll like any other.
		if (gesture.live && viewRef.current?.gpu) return
		const scrollTop = scrollerRef.current?.scrollTop ?? 0
		// (the echo of a position the grid wrote itself is no movement)
		if (scrollTop !== scrolled.current.top) noteMove(scrollTop)
		if (viewRef.current) trackSection(viewRef.current.layout, scrollTop)
		setView((current) => {
			if (!current) return current
			const items = visibleItems(current.layout, scrollTop, current.height, overscanFor(current))
			return items.start === current.items.start && items.end === current.items.end ? current : {...current, items}
		})
	}, [gesture, noteMove])

	const slots = useMemo(() => (view && !view.gpu ? slotsFor(view) : []), [view])
	// The rendition the mounted tiles want, from the device pixels each covers.
	// Near the seam that is the 192 the canvas draws its cells from, so a
	// crossing in either direction finds every visible thumbnail already in
	// the browser's cache and refetches nothing.
	const thumbSize: ThumbSize = view ? thumbSizeForTile(view.layout.tile * dpr) : 512
	const itemById = useMemo(() => new Map(slots.map((slot) => [slot.item.id, slot.item])), [slots])
	// A rested-on live tile plays its clip (mouse hover, DOM tiles only — the
	// canvas's tiles are below LIVE_MIN_TILE by definition): see useLiveHover
	const liveHover = useLiveHover({
		enabled: !reduceMotion && view !== null && !view.gpu && view.layout.tile >= LIVE_MIN_TILE,
		isLive: (id) => itemById.get(id)?.subKind === 'live',
	})
	// Headers in the window, less the current section's — its title is in the bar
	const headers = useMemo(
		() => (view ? headersFor(view).filter((header) => header.key !== current?.key) : []),
		[view, current],
	)

	// Reflow motion: elements register themselves by key; after every commit the
	// previous rect of each mounted element is compared with its new one
	const [tileEls] = useState(() => new Map<string, HTMLElement>())
	const [headerEls] = useState(() => new Map<string, HTMLElement>())
	const [motion] = useState(
		() =>
			new ReflowMotion((active) => {
				// Nothing is clickable (or hovers) while it's flying past
				if (layerRef.current) layerRef.current.style.pointerEvents = active ? 'none' : ''
			}),
	)
	useEffect(() => () => motion.stop(), [motion])
	const rects = useRef<{tiles: Map<string, Slot>; headers: Map<string, Header>} | null>(null)
	const appliedLayout = useRef<Layout | null>(null)
	useLayoutEffect(() => {
		if (!view) return
		const scroller = scrollerRef.current!
		const previousLayout = appliedLayout.current
		const changed = previousLayout !== view.layout
		appliedLayout.current = view.layout
		// How far this commit moved the scroll. The scroller is only read when
		// there is a layout to apply: this runs after every commit, and a read
		// here lays the page out in the middle of each one.
		let shift = 0
		if (changed) {
			const before = scroller.scrollTop
			scroller.scrollTop = view.scrollTop
			scrolled.current.top = scroller.scrollTop
			shift = scrolled.current.top - before
		}
		const previous = rects.current
		// What to animate from: the previous view, when this commit replaced it
		// — or, where the canvas was moving, the last blend it drew, which is
		// what is on screen
		const was = drawnLayout.current ?? previousLayout
		drawnLayout.current = null
		const from = changed && view.animate && previous && was ? {...previous, layout: was} : null
		const tiles = new Map<string, Slot>()
		for (const slot of slots) {
			tiles.set(slot.item.id, slot)
			if (!from) continue
			const el = tileEls.get(slot.item.id)
			// Where the tile was: its last rendered rect, or its place in the
			// previous layout if it only now entered the window
			const old = from.tiles.get(slot.item.id) ?? tileRect(from.layout, slot.item.id)
			if (!el || !old) continue
			const dy = old.y - slot.y + shift
			if (Math.abs(dy) < MAX_FLIGHT_VIEWPORTS * view.height) motion.seed(el, old.x - slot.x, dy, old.size / slot.size)
		}
		const placed = new Map<string, Header>()
		for (const header of headers) {
			placed.set(header.key, header)
			const old = from?.headers.get(header.key)
			const el = headerEls.get(header.key)
			if (old && el) motion.seed(el, 0, old.top - header.top + shift)
		}
		rects.current = {tiles, headers: placed}
	})
	// Its first rows are on screen, where it was to open: said once, and after
	// the effect above, which is what scrolls the grid there
	const onReadyRef = useRef(onReady)
	onReadyRef.current = onReady
	const shown = view !== null
	useLayoutEffect(() => {
		if (shown) onReadyRef.current?.()
	}, [shown])

	// Fetch ahead of the render window. `loadMore` is idempotent while a page is
	// in flight, so re-running on every window change is harmless. This also
	// tops up a first page too short to scroll, which would never ask for more.
	// While the rail's seek is paging it stands down: both would chain a fetch
	// from the same tail cursor, and the same page would splice in twice.
	useEffect(() => {
		if (!view || !hasMore || seek.busy) return
		const {start, end} = view.items
		const bottom = end < start ? 0 : rectOf(view.layout, end).y + view.layout.tile
		if (bottom >= view.layout.total - LOAD_AHEAD_VIEWPORTS * view.height) loadMore()
	}, [view, hasMore, loadMore, seek.busy])

	// ── Selection ──
	const selectedIds = selection.ids
	const selectionRef = useRef(selectedIds)
	useLayoutEffect(() => {
		selectionRef.current = selectedIds
	}, [selectedIds])
	const itemIds = useMemo(() => new Set(items.map((item) => item.id)), [items])
	// Items that left the list (deleted, or the list refetched) leave the
	// selection, and a grid that has only just mounted is a new list, which
	// keeps nothing it doesn't hold. Otherwise only what left: a jump along
	// the rail swaps one stretch of the timeline for another (see
	// use-seek.ts), which is the list changing and nothing leaving the
	// library. Nor while picking for an album, when the selection spans every
	// view and this list is only part of it.
	const picking = selection.pickingFor !== undefined
	const listed = useRef<{ids: ReadonlySet<string>; tail: typeof tail} | null>(null)
	useEffect(() => {
		const was = listed.current
		listed.current = {ids: itemIds, tail}
		if (picking || (was && was.tail !== tail)) return
		selection.retain(was?.ids ?? ANYTHING, itemIds)
	}, [itemIds, tail, picking, selection.retain])
	// … and for the same reason a marquee drag or ⌘A replaces only this
	// list's part of it: what was selected elsewhere is held
	const heldRef = useRef<ReadonlySet<string>>(NONE)
	useLayoutEffect(() => {
		const held = [...selectedIds].filter((id) => !itemIds.has(id))
		heldRef.current = held.length > 0 ? new Set(held) : NONE
	}, [selectedIds, itemIds])
	// The tile last toggled by a click: where a shift-click's range starts
	const rangeAnchor = useRef<string | null>(null)
	const select = (item: Item, range: boolean) => {
		const anchor = rangeAnchor.current
		if (range && anchor && anchor !== item.id) {
			const from = items.findIndex((candidate) => candidate.id === anchor)
			const to = items.findIndex((candidate) => candidate.id === item.id)
			if (from !== -1 && to !== -1) {
				const next = new Set(selectedIds)
				for (let index = Math.min(from, to); index <= Math.max(from, to); index++) next.add(items[index]!.id)
				selection.set(next)
				return
			}
		}
		selection.toggle(item.id)
		rangeAnchor.current = item.id
	}
	// A box dragged with the mouse selects what it covers. Which tiles those
	// are is arithmetic over the layout (itemsInRect), so it needs no DOM
	// measuring and covers rows that aren't mounted. The grid runs up under the
	// bar and down beneath the dock to the window's own edge, which a pointer
	// can't get past: holding the box over either scrolls.
	const marquee = useMarquee({
		scrollerRef,
		itemsInRect: (rect) => (viewRef.current ? itemsInRect(viewRef.current.layout, rect) : null),
		selectionRef,
		heldRef,
		edges: {top: frame.fadeTo, bottom: endSpacer},
		onSelect: selection.set,
	})
	// A finger swiped across the tiles in selection mode selects the run it
	// covers. Not while choosing a cover, which takes a single tap.
	const swipe = useSwipeSelect({
		scrollerRef,
		// Like the marquee, which tile is where is arithmetic over the layout,
		// so the range covers rows that aren't mounted and the canvas works the same way
		itemAt: (x, y) => {
			const layout = viewRef.current?.layout
			const index = layout && itemAt(layout, x, y)
			return layout && index !== undefined ? layout.items[index]!.id : undefined
		},
		between: (from, to) => {
			const layout = viewRef.current?.layout
			const start = layout?.indexOf.get(from)
			const stop = layout?.indexOf.get(to)
			if (!layout || start === undefined || stop === undefined) return null
			const ids: string[] = []
			for (let index = Math.min(start, stop); index <= Math.max(start, stop); index++) ids.push(layout.items[index]!.id)
			return ids
		},
		selectionRef,
		enabled: selection.selecting && !selection.coveringFor,
		edges: {top: frame.fadeTo, bottom: endSpacer},
		onSelect: selection.set,
	})

	// ── Zoom ──
	//
	// `columns` is the only zoom state and it is a float. A two-finger pinch,
	// Safari's trackpad gestures, ctrl/⌘ + wheel and the slider all move it,
	// and the grid follows it from one frame loop rather than from React — so
	// a gesture is a run of frames, not a run of renders. Above the seam each
	// frame hands the DOM a whole column count and the paced reflow above
	// turns that into springs; below it the frames are drawn as they come, at
	// fractional counts, and tiles slide between rows under your fingers.
	//
	// What the handlers below need from this render: they are created once, so
	// they read the newest of these rather than a stale closure — the
	// discipline the reflow springs already follow.
	const latest = useRef({reduceMotion})
	// How far the pinch's midpoint had travelled when the grid last followed it
	const panned = useRef(0)
	const frameRef = useRef(0)
	const drawnAt = useRef(0)
	const tickRef = useRef<(now: number) => void>(undefined!)
	// The layouts either side of the fractional column count a live gesture
	// sits at. Two per frame, each a running sum over the sections, and only
	// rebuilt when the gesture crosses a whole count.
	const cacheRef = useRef<{
		timeline: typeof timeline
		width: number
		inset: number
		isMobile: boolean
		at: Map<number, Layout>
	} | null>(null)
	const layoutOf = (count: number) => {
		const cache = cacheRef.current
		if (
			!cache ||
			cache.timeline !== timeline ||
			cache.width !== width ||
			cache.inset !== inset ||
			cache.isMobile !== isMobile
		) {
			cacheRef.current = {timeline, width, inset, isMobile, at: new Map()}
		}
		const at = cacheRef.current!.at
		const known = at.get(count)
		if (known) return known
		const size = tileSizeFor(width, count, isMobile)
		const built = layoutAt(timeline, count, size, tileGap(size, isMobile), Math.max(0, inset - HEADER_HEIGHT))
		if (at.size > 4) at.clear()
		at.set(count, built)
		return built
	}
	// The moments a search matched, for the canvas: read when a frame is drawn
	const momentsRef = useRef(ranked?.moments)
	momentsRef.current = ranked?.moments
	// Hand the canvas a frame. At rest that is the committed view; during a
	// gesture it is whatever the blend has just been moved to.
	const paint = (
		live: {layout: Layout; items: {start: number; end: number}; scrollTop: number} | null,
		racing = false,
	) => {
		const handle = canvasRef.current
		const committed = viewRef.current
		if (!handle || !committed?.gpu) return
		// While a gesture owns the canvas its own frames are what is drawn: a
		// hover or a commit painting the resting layout in between would flash
		// it under the fingers, and re-tier the atlas mid-gesture
		if (live === null && gesture.live) return
		handle.draw(
			{
				layout: live?.layout ?? committed.layout,
				items: live?.items ?? committed.items,
				scrollTop: live?.scrollTop ?? scrollerRef.current?.scrollTop ?? committed.scrollTop,
				viewport: {width: committed.width, height: committed.height},
				selected: selectionRef.current,
				hovered: hoveredRef.current,
				lifted: liftedRef.current,
				moments: momentsRef.current,
				focal: eyeRef.current,
				settled: live === null,
				animate: !reduceMotion,
			},
			racing,
		)
	}
	// The tile the lightbox has lifted (see tile-lift.ts): a rule for the tiles
	// that are elements, a cell left out of the frame for the ones that are not
	const liftedRef = useRef<string | undefined>(undefined)
	const [tileLift] = useState(createTileLift)
	useEffect(
		() => () => {
			liftedRef.current = undefined
			tileLift.dispose()
		},
		[tileLift],
	)
	const paintRef = useRef(paint)
	useLayoutEffect(() => {
		paintRef.current = paint
	})
	const liftTileOf = useCallback(
		(id: string | undefined) => {
			if (id === liftedRef.current) return
			liftedRef.current = id
			tileLift.set(id)
			paintRef.current(null)
		},
		[tileLift],
	)
	// The stops the gesture may reach, and the count the grid is at when it did
	// not put it there itself: a change of preference, or of width. Only then —
	// a step taken without a spring to run has told the gesture where it is
	// going but not yet the grid, and a render in between must not hand the
	// gesture back the count the grid still has.
	useLayoutEffect(() => {
		gesture.range = columnRange(width, isMobile, floor)
		gesture.adopt(columnValue(width, tileSize, isMobile, floor))
	}, [gesture, width, isMobile, floor, tileSize])
	useLayoutEffect(() => {
		latest.current = {reduceMotion}
		// One frame of the gesture: advance the zoom, pan with the pinch, and
		// either hand the DOM the whole column count it has reached, or — on
		// the canvas, where a layout costs microseconds — draw the fractional
		// one, so tiles slide from the end of one row to the start of the next
		// under your fingers instead of stepping there.
		tickRef.current = (now) => {
			frameRef.current = 0
			const seconds = Math.max(0, (now - drawnAt.current) / 1000)
			drawnAt.current = now
			const moved = gesture.advance(seconds, now)
			const scroller = scrollerRef.current
			// A pinch pans as well as zooms; one that only zoomed would feel
			// nailed down. The anchor travels with the pan, so the reflow that
			// follows puts the tile back where the fingers left it rather than
			// where they picked it up.
			const panBy = moved.pan.y - panned.current
			if (scroller && panBy !== 0) {
				panned.current = moved.pan.y
				scroller.scrollTop -= panBy
				const held = anchorRef.current
				if (held) anchorRef.current = {id: held.id, top: held.top + panBy}
			}
			focalRef.current = moved.focal
			if (moved.focal) eyeRef.current = moved.focal
			// The stop this frame may commit: a lean past either end is drawn
			// (below), never committed
			const whole = Math.round(Math.min(gesture.range.max, Math.max(gesture.range.min, moved.columns)))
			const committed = viewRef.current
			if (committed?.gpu && scroller && moved.live && tileSizeFor(width, whole, isMobile) < bounds.min) {
				const low = Math.floor(moved.columns)
				const blended = blend(layoutOf(low), layoutOf(low + 1), moved.columns - low)
				const anchor = anchorRef.current
				const anchored = anchor && anchoredScrollTop(blended, anchor)
				const scrollTop = Math.max(0, Math.min(anchored ?? scroller.scrollTop, blended.total + endSpacer - height))
				if (contentRef.current) contentRef.current.style.height = `${blended.total + endSpacer}px`
				scroller.scrollTop = scrollTop
				const items = visibleItems(blended, scrollTop, height, overscanFor({layout: blended, height, gpu: true}))
				paint({layout: blended, items, scrollTop}, moved.racing)
				slideHeaders(blended, scrollTop)
				drawnLayout.current = blended
				// Keep the settle inside the same gesture, so the anchor holds
				adoptedAt.current = now
			} else if (whole !== columns) {
				setTileSize(tileSizeFor(width, whole, isMobile))
			} else if (committed?.gpu && scroller && !moved.live && committed.layout === layout) {
				// Let go at the stop it started from: the live frames moved the
				// geometry and no new layout is coming, so put the committed one
				// back by hand. When one IS pending (a paced adoption after
				// crossing the seam), restoring here would snap the grid back to
				// the mosaic and poison the flight the commit springs from.
				restore(committed, scroller)
			}
			// Past the last stop the mosaic leans as layout — the blend above
			// simply draws beyond the end — but the DOM commits whole stops
			// only, so it leans as a scale about the fingers instead: the grid
			// tries to grow past the limit and can't quite, and the release
			// spring carries it home. Visual only — no reflow and no scroll
			// geometry — so a frame of it costs a compositor transform.
			const content = contentRef.current
			if (content && !committed?.gpu) {
				if (moved.overshoot !== 1 && scroller) {
					const focal = moved.focal ?? {x: width / 2, y: height / 2}
					content.style.transformOrigin = `${focal.x}px ${scroller.scrollTop + focal.y}px`
					content.style.transform = `scale(${moved.overshoot})`
				} else if (content.style.transform) {
					content.style.transform = ''
					content.style.transformOrigin = ''
				}
			}
			for (const listener of zoomListeners) listener()
			if (moved.live) pump()
		}
	})
	// Headers stay real elements over the canvas; while the grid is moving
	// they are transformed from where the last commit put them, and the map
	// the settle springs from is kept in step so frame N+1 paints exactly
	// where frame N did.
	const slideHeaders = (layout: Layout, scrollTop: number) => {
		const committed = viewRef.current
		const placed = rects.current
		// Both layouts come from the same grouping, so a section is the same
		// section in each and its geometry is one index away
		if (!committed || !placed || committed.layout.sections !== layout.sections) return
		const overscan = overscanFor({layout, height, gpu: true})
		const live = new Map<string, Header>()
		layout.sections.forEach((section, index) => {
			const top = layout.tops[index]!
			if (top + HEADER_HEIGHT < scrollTop - overscan || top > scrollTop + height + overscan) return
			live.set(section.key, {key: section.key, title: section.title, top})
			const el = headerEls.get(section.key)
			if (el) el.style.transform = `translateY(${top - committed.layout.tops[index]!}px)`
		})
		for (const [key, el] of headerEls) if (!live.has(key)) el.style.transform = ''
		rects.current = {tiles: placed.tiles, headers: live}
	}

	// Back where it started: no layout changed, so nothing commits on its own
	// and the geometry the live frames wrote has to be put back by hand
	const restore = (committed: View, scroller: HTMLDivElement) => {
		const anchor = anchorRef.current
		const anchored = anchor && anchoredScrollTop(committed.layout, anchor)
		const total = committed.layout.total + endSpacer
		const scrollTop = Math.max(0, Math.min(anchored ?? scroller.scrollTop, total - height))
		if (contentRef.current) contentRef.current.style.height = `${total}px`
		scroller.scrollTop = scrollTop
		for (const el of headerEls.values()) el.style.transform = ''
		trackSection(committed.layout, scrollTop)
		setView({
			...committed,
			scrollTop,
			items: visibleItems(committed.layout, scrollTop, height, overscanFor(committed)),
		})
	}
	// The loop runs only while something is moving and stops the moment it
	// rests: nothing here is ever on a timer.
	const pump = useCallback(() => {
		if (frameRef.current) return
		drawnAt.current = performance.now()
		frameRef.current = requestAnimationFrame((now) => tickRef.current(now))
	}, [])
	// The tile a gesture holds still, taken once when it starts: every frame
	// of it puts that tile back where it was rather than drifting stop by stop
	const takeAnchor = useCallback((focal: {x?: number; y: number} | null) => {
		const committed = viewRef.current
		const scroller = scrollerRef.current
		if (!committed || !scroller) return
		const at = focal ?? {y: defaultFocalY(scroller.scrollTop, committed.height)}
		anchorRef.current = findAnchor(committed.layout, scroller.scrollTop, at) ?? null
	}, [])
	const marqueeEnd = marquee.end
	const swipeEnd = swipe.end
	useEffect(() => {
		const scroller = scrollerRef.current
		if (!scroller) return
		// A grid of fixed tiles takes the pinch all the same, and does nothing
		// with it: left to the browser, it would zoom the page
		if (fixed) return attachPinch(scroller, {start() {}, move() {}, end() {}})
		const detach = attachPinch(scroller, {
			start: (focal) => {
				// A zoom and a box drag or swipe cannot both own the pointer
				marqueeEnd()
				swipeEnd()
				panned.current = 0
				takeAnchor(focal)
				gesture.begin(focal)
				pump()
			},
			move: (factor, pan) => {
				gesture.scale(factor, pan)
				pump()
			},
			end: () => {
				gesture.release(!latest.current.reduceMotion)
				pump()
			},
		})
		return () => {
			detach()
			cancelAnimationFrame(frameRef.current)
			frameRef.current = 0
			gesture.cancel()
		}
	}, [gesture, pump, marqueeEnd, swipeEnd, takeAnchor, fixed])

	// Every committed view, and every change of selection, reaches the canvas
	// here; a hover reaches it from the pointer handler below, and a live
	// gesture from its own frame loop.
	// After every commit: the view, the selection, a resize that reshaped the
	// atlas, or the canvas simply being new. A draw is a fifth of a
	// millisecond, so the cheap thing is to do it and the expensive thing
	// would be working out whether it was needed.
	useLayoutEffect(() => {
		if (view?.gpu) paint(null)
	})

	// Which tile a pointer is over, in the scroller's own coordinates. Below
	// the seam this is how a click, a context menu and the hover wash find
	// their tile, since there is no element to hit.
	const pointIn = (event: {clientX: number; clientY: number}) => {
		const scroller = scrollerRef.current
		if (!scroller) return undefined
		const bounds = scroller.getBoundingClientRect()
		return {x: event.clientX - bounds.left, y: event.clientY - bounds.top + scroller.scrollTop}
	}
	const itemAtPoint = (event: {clientX: number; clientY: number}) => {
		const committed = viewRef.current
		if (!committed?.gpu) return undefined
		const point = pointIn(event)
		const index = point && itemAt(committed.layout, point.x, point.y)
		return index === undefined ? undefined : committed.layout.items[index]
	}
	const trackHover = (event: {clientX: number; clientY: number}) => {
		const committed = viewRef.current
		const scroller = scrollerRef.current
		if (!committed?.gpu || !scroller) return
		const bounds = scroller.getBoundingClientRect()
		eyeRef.current = {x: event.clientX - bounds.left, y: event.clientY - bounds.top}
		const id = itemAtPoint(event)?.id
		if (id === hoveredRef.current) return
		hoveredRef.current = id
		paint(null)
	}
	const leaveHover = () => {
		if (hoveredRef.current === undefined) return
		hoveredRef.current = undefined
		paint(null)
	}

	// The context died (see noteContextLoss for what a second one costs). The
	// tiles spring up to the seam rather than leaving anyone looking at a blank
	// page — for this session only: nobody chose that size, so it isn't stored.
	const onContextLost = () => {
		noteContextLoss()
		setGpuFailed(true)
		setTileSize(bounds.min, {persist: false})
	}

	// What the actions bar drives and the lightbox measures. Republished only
	// when the width, the floor or the seam changes, so the bar does not
	// re-render for every frame of a gesture.
	const setColumns = useCallback(
		(columns: number, live: boolean) => {
			if (!gesture.live) takeAnchor(null)
			if (live) gesture.to(columns)
			else gesture.settle(columns, !latest.current.reduceMotion)
			pump()
		},
		[gesture, pump, takeAnchor],
	)
	const liveColumns = useCallback(() => (gesture.live ? gesture.columns : null), [gesture])
	const onLiveColumns = useCallback(
		(listener: () => void) => {
			zoomListeners.add(listener)
			return () => void zoomListeners.delete(listener)
		},
		[zoomListeners],
	)
	// Picking Days or Months while the grid is a mosaic means "show me those",
	// which is a zoom: come back up to where headers make sense. The same
	// thought as tapping Years in iOS Photos, the other way about. Told by the
	// bar rather than watched for, because the pick is often no change of
	// state at all: Months is the default, and the mosaic shows years
	// whatever is picked.
	// The seam is the most columns elements can draw, not the nearest whole
	// count to the smallest tile they can: rounding up lands a hair below it.
	const regroup = useCallback(
		(picked: Zoom) => {
			if (!gpu || picked === 'years') return
			setColumns(columnRange(width, isMobile).max, false)
		},
		[gpu, setColumns, width, isMobile],
	)
	const tileRectOf = useCallback(
		(id: string) => {
			const scroller = scrollerRef.current
			const current = viewRef.current
			if (!scroller || !current) return null
			const rect = tileRect(current.layout, id)
			if (!rect) return null
			const bounds = scroller.getBoundingClientRect()
			return {
				left: bounds.left + rect.x,
				top: bounds.top + rect.y - scroller.scrollTop,
				width: rect.size,
				height: rect.size,
				radius: tileRadius(rect.size, isMobile),
			}
		},
		[isMobile],
	)
	// If the item's tile isn't fully in the band the eye can see — below the
	// bar floating over the top — jump the scroll to centre it there. The
	// caller is the lightbox mid-close, whose backdrop hides the jump; the
	// picture then flies back to a tile that is really on screen.
	const revealTileOf = useCallback(
		(id: string) => {
			const scroller = scrollerRef.current
			const current = viewRef.current
			if (!scroller || !current) return
			const rect = tileRect(current.layout, id)
			if (!rect) return
			const top = rect.y - scroller.scrollTop
			if (top >= inset && top + rect.size <= current.height) return
			const centred = rect.y + rect.size / 2 - (inset + current.height) / 2
			scroller.scrollTop = Math.max(0, Math.min(centred, current.layout.total + endSpacer - current.height))
		},
		[inset, endSpacer],
	)
	// An item the list on screen doesn't hold: its stretch of the timeline is
	// brought on screen the way the rail jumps to a month (see use-seek.ts) —
	// from the item's own moment, so it is the stretch's first tile — and the
	// grid lands on it. Asked for by the lightbox, whose backdrop hides the jump.
	const seekStart = seek.start
	const seekTileOf = useCallback(
		(id: string, takenAt: number) => {
			if (viewRef.current?.layout.indexOf.has(id)) return
			seekStart(
				monthKeyOf(takenAt),
				({first, show}) => {
					// The list that holds the moment is the one on screen (it has
					// run that far, or has nothing more): only the scroll is left
					if (viewRef.current?.layout.items[0]?.id === first) {
						show()
						return revealTileOf(id)
					}
					landingRef.current = {
						first,
						top: ({layout, height: viewport}) => {
							const rect = tileRect(layout, id)
							return rect ? rect.y + rect.size / 2 - (inset + viewport) / 2 : undefined
						},
					}
					show()
				},
				{before: takenAt + 1},
			)
		},
		[seekStart, revealTileOf, inset],
	)
	useEffect(() => {
		if (width === 0) return
		setGrid({
			width,
			floor,
			grouping,
			setColumns,
			liveColumns,
			onLiveColumns,
			regroup,
			tileRect: tileRectOf,
			revealTile: revealTileOf,
			liftTile: liftTileOf,
			seekTile: seekTileOf,
		})
		return () => setGrid(null)
	}, [
		width,
		floor,
		grouping,
		setGrid,
		setColumns,
		liveColumns,
		onLiveColumns,
		regroup,
		tileRectOf,
		revealTileOf,
		liftTileOf,
		seekTileOf,
	])

	// ⌘A selects everything in the view — the keyboard's way in — and Escape
	// leaves; not while picking for an album, when a selection gathered
	// across views is too much to lose to a stray key (Cancel is in the bar).
	// Everything, not everything loaded: a timeline of twenty thousand has two
	// hundred in hand when it opens, and "200 selected" over a library that
	// size would have Delete quietly take a hundredth of what was asked. What
	// is loaded is selected at once and the rest as soon as the list has been
	// paged to its end (see Seek.loadAll), the bar holding its actions until
	// then (PhotosSelection.selectingAll). A ranked search's results are
	// Search's pages, not the timeline's, and are paged by their own list.
	const loadAll = ranked?.loadAll ?? seek.loadAll
	const isWindowActive = useWindowActiveCheck()
	useEffect(() => {
		const onKey = (event: KeyboardEvent) => {
			// Only while Photos is the window in front (not while it leaves)
			if (!isWindowActive()) return
			const target = event.target as Element
			if (target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement) return
			// Only while the grid is the top layer: a lightbox, dialog or menu
			// over it gets its own Escape
			const layer = target.closest('[role="dialog"], [role="alertdialog"], [role="menu"]')
			if (layer && !layer.contains(scrollerRef.current)) return
			if (event.key === 'Escape' && selection.selecting && !picking) selection.done()
			// Picking for an album keeps its Escape too, so it doesn't reach the
			// window and close Photos with the picks
			else if (event.key === 'Escape' && picking) {
				// Held, not acted on: Cancel is in the bar
			} else if (event.key === 'a' && (event.metaKey || event.ctrlKey)) {
				// All of it is here already: the whole list, loaded to its end
				if (!hasMore && before === undefined) selection.set([...heldRef.current, ...itemIds])
				else selection.selectAll(itemIds, loadAll(), heldRef.current)
			} else return
			// … and the sheet, which would otherwise take the Escape, doesn't get it
			event.preventDefault()
			event.stopPropagation()
		}
		// Captured at the window, ahead of the sheet's own listener on the document
		window.addEventListener('keydown', onKey, {capture: true})
		return () => window.removeEventListener('keydown', onKey, {capture: true})
	}, [
		selection.selecting,
		selection.done,
		selection.set,
		selection.selectAll,
		itemIds,
		picking,
		hasMore,
		before,
		loadAll,
		isWindowActive,
	])

	const formattedCount = formatNumberI18n({n: items.length, showDecimals: false, locale: i18n.language})
	const loaderTop = view?.layout.loaderTop
	const showLoader = view !== null && loaderTop !== undefined && view.items.end >= view.layout.items.length - 1
	const footerTop = view?.layout.footerTop
	const showFooter =
		footer !== undefined && view !== null && footerTop !== undefined && view.items.end >= view.layout.items.length - 1

	return (
		// The scroller is the grid's box: rows are laid out for its client size,
		// which no scrollbar takes from (see modules/scrollbars). The time rail
		// sits over it as a sibling, so its pointer never starts a marquee, and
		// while it shows it owns the right edge alone: the scrollbar is hidden
		// (see FadedScroller).
		<div className='relative h-full w-full'>
			<FadedScroller
				ref={scrollerRef}
				className='touch-pan-y'
				frame={frame}
				hideScrollbar={showRail}
				onScroll={onScroll}
				{...marquee.handlers}
				// While a cover is being chosen a drag has nothing to select — the
				// mode takes single clicks only — so no marquee session starts
				onPointerDown={(event) => {
					if (!selection.coveringFor) marquee.handlers.onPointerDown(event)
				}}
				onPointerMove={(event) => {
					marquee.handlers.onPointerMove(event)
					trackHover(event)
				}}
				onPointerLeave={leaveHover}
			>
				{/* Until the grid knows its width it has only what is above it to show, where it will be */}
				{!view && header && (
					<div className='relative'>
						<div className='absolute inset-x-0 z-10' style={{top: inset - header.height, height: header.height}}>
							{header.node}
						</div>
					</div>
				)}
				{view && (
					<div
						ref={contentRef}
						className='relative select-none'
						{...liveHover.handlers}
						// Corner radius follows the tile size, like the gap (see tileRadius)
						style={{
							height: view.layout.total + endSpacer,
							['--umbrel-photos-tile-radius' as string]: `${tileRadius(view.layout.tile, isMobile)}px`,
						}}
					>
						{header && (
							<div className='absolute inset-x-0 z-10' style={{top: inset - header.height, height: header.height}}>
								{header.node}
							</div>
						)}
						{headers.map((header) => (
							<GroupHeader key={header.key} header={header} registry={headerEls} />
						))}
						<TileLayer
							ref={layerRef}
							items={itemById}
							inDeleted={inDeleted}
							inHidden={inHidden}
							selecting={selection.selecting}
							selected={selectedIds}
							itemAtPoint={itemAtPoint}
							moments={ranked?.moments}
							onSelect={select}
						>
							{view.gpu && plan ? (
								// One image, and it says so: a screen reader announcing
								// ten thousand buttons would be worse than useless, and
								// the zoom control — which is keyboard operable and
								// announces "N per row" — is always one control away
								<div
									role='img'
									aria-label={t('photos-listing.zoomed-out-label', {count: items.length, formattedCount})}
								>
									<TileCanvas
										ref={canvasRef}
										plan={plan}
										cell={cellForBand(view.layout.tile, dpr, plan, bandFor({width, height}))}
										onLost={onContextLost}
									/>
								</div>
							) : (
								slots.map(({index, item, x, y, size}) => (
									<TileSlot
										key={item.id}
										index={index}
										item={item}
										x={x}
										y={y}
										size={size}
										thumbSize={thumbSize}
										warmUntil={view.warmUntil}
										momentMs={ranked?.moments.get(item.id)?.startMs}
										momentStill={ranked?.moments.get(item.id)?.thumbnail}
										live={liveHover.clip?.id === item.id ? (liveHover.clip.active ? 'playing' : 'ending') : undefined}
										registry={tileEls}
										selected={selectedIds.has(item.id)}
										selectable={selection.selecting}
										// A person's face is taken from a photo
										unavailable={selection.coveringFor?.kind === 'person' && item.kind === 'video'}
										thumbnailQueue={thumbnailQueue}
									/>
								))
							)}
						</TileLayer>
						{/* The marquee, in the grid's coordinates so it scrolls with it; useMarquee shows and sizes it */}
						<div ref={marquee.boxRef} aria-hidden className={marqueeBoxClass} />
						{showLoader && (
							<div
								className='absolute inset-x-0 flex items-center justify-center'
								style={{top: loaderTop, height: LOADER_HEIGHT}}
							>
								<TbLoader className='size-4 animate-spin opacity-50 shadow-xs' />
							</div>
						)}
						{showFooter && (
							<div
								className='absolute inset-x-0 flex items-center justify-center'
								style={{top: footerTop, height: FOOTER_HEIGHT}}
							>
								{footer}
							</div>
						)}
					</div>
				)}
			</FadedScroller>
			{/* (Not before the grid has anything on screen: a grid opening on a
			    month is waiting on a seek of its own, which a rail would also drive) */}
			{showRail &&
				view !== null &&
				(touchScrub ? (
					<DateScrubber
						buckets={railBuckets}
						scrollerRef={scrollerRef}
						contentRef={contentRef}
						viewRef={viewRef}
						landingRef={landingRef}
						frame={frame}
						height={height}
						endSpacer={endSpacer}
						seek={seek}
					/>
				) : (
					<TimeRail
						buckets={railBuckets}
						scrollerRef={scrollerRef}
						contentRef={contentRef}
						viewRef={viewRef}
						landingRef={landingRef}
						frame={frame}
						height={height}
						endSpacer={endSpacer}
						seek={seek}
					/>
				))}
		</div>
	)
}

// The tiles mounted for a view, in item order — the order never changes
// across reflows, so React never has to move a tile's element
function slotsFor({layout, items}: View): Slot[] {
	const slots: Slot[] = []
	for (let index = items.start; index <= items.end; index++) {
		slots.push({index, item: layout.items[index]!, ...rectOf(layout, index)})
	}
	return slots
}

// … and the headers over them: the band the mounted tiles themselves span,
// which is the one thing scrolling keeps up to date. `view.scrollTop` is
// where the view was *committed*, and the page scrolls out from under it
// (see onScroll), so a header asked for by scroll position would be the set
// that was right at the last reflow and would only be corrected by the next.
function headersFor({layout, items}: View): Header[] {
	if (items.end < items.start) return []
	return headersIn(layout, rectOf(layout, items.start).y, rectOf(layout, items.end).y + layout.tile)
}

// A callback ref that registers the element under `key`. The cleanup only
// removes its own registration: React detaches and re-attaches refs for
// reasons other than unmounting (Strict Mode, a changed callback), and an
// element in flight must survive that — the motion loop keeps its body until
// it rests, whatever happens to the registration.
function useRegistration(key: string, registry: Map<string, HTMLElement>) {
	return useCallback(
		(el: HTMLElement | null) => {
			if (!el) return
			registry.set(key, el)
			return () => {
				if (registry.get(key) === el) registry.delete(key)
			}
		},
		[key, registry],
	)
}

const GroupHeader = memo(function GroupHeader({
	header,
	registry,
}: {
	header: Header
	registry: Map<string, HTMLElement>
}) {
	const ref = useRegistration(header.key, registry)
	return (
		// Inset by the padding a phone's edge-to-edge grid gave up, so a date
		// still lines up with the page's title over it (see ListingSurface)
		<h2
			ref={ref}
			className='pointer-events-none absolute inset-x-0 flex items-end px-[var(--umbrel-photos-gutter,0px)] pb-2 text-17 leading-none font-semibold text-white/90'
			style={{top: header.top, height: HEADER_HEIGHT}}
		>
			{header.title}
		</h2>
	)
})

const TileSlot = memo(function TileSlot({
	index,
	item,
	x,
	y,
	size,
	thumbSize,
	warmUntil,
	momentMs,
	momentStill,
	live,
	registry,
	selected,
	selectable,
	unavailable,
	thumbnailQueue,
}: {
	index: number
	item: Item
	x: number
	y: number
	size: number
	thumbSize: ThumbSize
	warmUntil: number
	momentMs?: number
	momentStill?: string
	live?: 'playing' | 'ending'
	registry: Map<string, HTMLElement>
	selected: boolean
	selectable: boolean
	unavailable: boolean
	thumbnailQueue: ThumbnailQueue
}) {
	const ref = useRegistration(item.id, registry)
	return (
		// A container, so the tile can drop its badges when it gets too small
		// for them without being told its size. Compositing is the motion
		// loop's business, and only while the tile is in flight.
		<div ref={ref} className='@container absolute origin-top-left' style={{left: x, top: y, width: size, height: size}}>
			<ItemTile
				item={item}
				thumbSize={thumbSize}
				warmUntil={warmUntil}
				momentMs={momentMs}
				momentStill={momentStill}
				live={live}
				selected={selected}
				selectable={selectable}
				unavailable={unavailable}
				thumbnailQueue={thumbnailQueue}
				thumbnailIndex={index}
			/>
		</div>
	)
})
