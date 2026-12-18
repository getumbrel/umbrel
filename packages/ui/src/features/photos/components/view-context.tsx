import {useIsFetching} from '@tanstack/react-query'
import type {Map as MapLibreMap} from 'maplibre-gl'
import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react'
import {useLocation, useNavigate, useSearchParams} from 'react-router-dom'

import {clampTileSize, defaultTileSize} from '@/features/photos/components/listing/timeline-rows'
import {useLevelState, type LibraryLevel} from '@/features/photos/components/timeline-cards/use-level'
import {BASE_ROUTE_PATH, SEARCH_QUERY_KEY, type PhotoSubKind} from '@/features/photos/constants'
import {HOLD_MS, refinesQuery} from '@/features/search/refine'
import {useIsMobile} from '@/hooks/use-is-mobile'

export type Zoom = 'years' | 'months' | 'days'

// What the timeline grid on screen offers the rest of Photos. Null when there
// is no grid — a collections page, say. Published by the grid itself, because
// two of the four answers are the grid's alone: how far out its renderer can
// draw, and where a tile actually is.
export type GridHandle = {
	// Content width, so the zoom control can offer exactly the column counts
	// this width allows
	width: number
	// … down to the smallest tile the grid can draw: the DOM's minimum, or
	// smaller where the canvas is there to draw them (see gpu/capability.ts).
	// The zoom range can never outrun the renderer, because the renderer sets
	// it.
	floor: number
	// The date grouping actually on screen. Below the seam it is always years
	// — a day header is taller than two rows of tiles down there, and there
	// are tens of thousands of them — whatever the user last chose, which is
	// kept and comes back the moment they come back up.
	grouping: Zoom
	// Drive the zoom, in columns. `live` means a gesture owns it: fractional
	// counts are allowed, nothing renders per frame and nothing is persisted
	// until it lets go.
	setColumns: (columns: number, live: boolean) => void
	// … and read it back while a gesture or its settle owns it: the fractional
	// count it is at, null at rest. A pinch runs in the grid's frame loop, off
	// React's render path, so the loop notifies and the zoom control follows
	// by subscription (useSyncExternalStore) rather than through a render.
	liveColumns: () => number | null
	onLiveColumns: (listener: () => void) => () => void
	// The user picked a grouping. Below the seam the grid shows years whatever
	// is picked, so Days or Months there means "show me those": a zoom back up
	// to where headers make sense.
	regroup: (zoom: Zoom) => void
	// Where a tile is on screen right now, taken from the layout rather than
	// the DOM — so a picture can fly from a tile that is a canvas cell, or one
	// that is not mounted at all
	tileRect: (id: string) => {left: number; top: number; width: number; height: number; radius: number} | null
	// Bring an item's tile on screen, jumping the scroll if it is off it — so
	// the lightbox, closed on an item stepped far from where it opened, leaves
	// the timeline at that item with a tile for the picture to fly back to
	revealTile: (id: string) => void
	// The lightbox has this item's picture in the air — flying out of the grid,
	// up on the stage, flying home — so its tile is empty until it lands
	// (undefined). Takes effect at once, in either renderer, without a render.
	liftTile: (id: string | undefined) => void
	// Put the stretch of the timeline around an item the list doesn't hold on
	// screen, with the grid on its tile — for the lightbox opened on a picture
	// from a link or a reload, or stepped to one above where a jump landed: the
	// list it steps through and its filmstrip shows is then that picture's own
	// neighbourhood, and closing leaves the timeline at it
	seekTile: (id: string, takenAt: number) => void
}

// How many items a list asks for at a time. A screenful at a 14px tile is
// thousands of them and at a 400px tile it is a dozen, so the page follows
// the zoom the app opens at — once per session, because the limit is part of
// a query's identity: every list under the provider (the grid, the lightbox,
// the selection bar) must ask with the same one to share a cache, and
// changing it mid-session would throw away every page already loaded.
export function pageSizeFor(tile: number) {
	return tile >= 96 ? 200 : tile >= 40 ? 500 : 1000
}

// The page size a session will open Photos with, read the way the provider
// below reads it, so a list warmed before Photos mounts has the same identity
export function initialPageSize(isMobile: boolean) {
	return pageSizeFor(readStoredTileSize() ?? defaultTileSize(isMobile))
}

// One narrowing the search field has turned into structure: a stretch of the
// calendar, a source, an album, a person, a place, the photo/video split, or
// a subKind (Live Photos, Panoramas, Screenshots, 360°). Free text stays text:
// where smart search runs it is read for what it means, elsewhere it matches
// file names and camera make/model (see search/plan.ts for which). Within a
// dimension tokens broaden (either source), across dimensions they narrow
// (that source AND that month) — see the Photos Filter contract in umbreld.
// A place is the one token only Search understands: it has no list filter.
export type SearchToken =
	| {type: 'date'; label: string; from: number; to: number}
	| {type: 'source'; id: string; label: string}
	| {type: 'album'; id: string; label: string}
	| {type: 'person'; id: string; label: string}
	| {type: 'place'; id: string; label: string}
	| {type: 'kind'; kind: 'photo' | 'video'}
	| {type: 'subKind'; subKind: PhotoSubKind; label: string}

// What makes two tokens the same one: the narrowing, whatever it is labelled
export const tokenKey = (token: SearchToken) =>
	token.type === 'date'
		? `date-${token.from}-${token.to}`
		: token.type === 'kind'
			? `kind-${token.kind}`
			: token.type === 'subKind'
				? `subkind-${token.subKind}`
				: `${token.type}-${token.id}`

// What a search's tokens mean to a list query: the filter fields they
// contribute
export type SearchFilter = {
	kind?: 'photo' | 'video'
	subKind?: PhotoSubKind
	sourceIds?: string[]
	albumIds?: string[]
	personIds?: string[]
	dates?: {from: number; to: number}[]
}

// The filter fields a search's tokens contribute (text aside)
export function tokensFilter(tokens: readonly SearchToken[]): SearchFilter {
	const ids = (type: 'source' | 'album' | 'person') => {
		const found = tokens.flatMap((token) => (token.type === type ? [token.id] : []))
		return found.length > 0 ? found : undefined
	}
	const dates = tokens.flatMap((token) => (token.type === 'date' ? [{from: token.from, to: token.to}] : []))
	return {
		kind: tokens.find((token) => token.type === 'kind')?.kind,
		subKind: tokens.find((token) => token.type === 'subKind')?.subKind,
		sourceIds: ids('source'),
		albumIds: ids('album'),
		personIds: ids('person'),
		dates: dates.length > 0 ? dates : undefined,
	}
}

export type PhotosSearch = {
	// What's in the field right now (applied to the grid after a beat)
	text: string
	setText: (text: string) => void
	// … and the text the grid is narrowed by: the field's, trimmed, a beat
	// behind the typing
	appliedText: string
	// Replaces the whole search at once, applied without the beat — for a
	// change that is a decision (taking an understood chip off) not typing
	replace: (text: string, tokens: SearchToken[]) => void
	tokens: SearchToken[]
	// Adds unless already there; a kind token replaces the other kind (a
	// photo/video split has two sides, and picking one means not the other)
	addToken: (token: SearchToken) => void
	removeToken: (index: number) => void
	clear: () => void
	// Asks the whole library what was asked of a view of it (an album, a
	// person, a section): the one navigation the search is taken along on
	widen: () => void
	// The field is on stage: wide, focused, suggestions beneath
	open: boolean
	setOpen: (open: boolean) => void
	// Whether anything is narrowing the grid
	active: boolean
}

// A timeline opened part-way down: which list (see listKey in use-items),
// and the moment (epoch ms) it runs back from
export type TimelineTail = {list: string; before: number}

type PhotosView = {
	// What a timeline's date headers are grouped by, chosen from its bar. Not
	// the Library's: there the same three words are its levels (see `levels`),
	// and its grid's headers follow the zoom.
	zoom: Zoom
	setZoom: (zoom: Zoom) => void
	// The Library as years, as months or as its photos (see timeline-cards/)
	levels: LibraryLevel
	// The page size every items list asks with; see pageSizeFor
	pageSize: number
	// The tail a jump down the timeline has put on screen in place of the list
	// from the top (see useItems, and time-rail/use-seek.ts which opens and
	// closes it): here, so the grid, the lightbox and the selection bar all
	// read the same list. Null when every list starts at its newest item.
	tail: TimelineTail | null
	setTail: (tail: TimelineTail | null) => void
	search: PhotosSearch
	// Preferred tile width in px. The grid rounds it to whole columns for its
	// width, so it's device independent; see TILE_SIZE
	tileSize: number
	// The user chose a size (a pinch, the slider, its keys): the one way the
	// preference is ever written. `persist: false` is a size the app forces on
	// this session alone (the canvas lost, see TimelineGrid), not a choice.
	setTileSize: (size: number, options?: {persist?: boolean}) => void
	grid: GridHandle | null
	setGrid: (grid: GridHandle | null) => void
	// Title of the timeline section at the top of the grid (null when there is
	// no grid), shown by the actions bar in the row the grid scrolls under
	section: string | null
	setSection: React.Dispatch<React.SetStateAction<string | null>>
	// The stretch of the map its list is showing, how many photos are in it
	// and what the place is called, published by the map page while it is up
	// (null elsewhere): the list beside the map, the lightbox opened from it
	// and the bar's title and count all read the map's area from here
	mapArea: MapArea | null
	setMapArea: (area: MapArea | null) => void
	// The map's controls, for the bar to lay out beside the search (null
	// while there is no map)
	mapControls: MapControls | null
	setMapControls: (controls: MapControls | null) => void
}

// A map stretch, in degrees: west is east of east across the antimeridian
export type MapBounds = {west: number; south: number; east: number; north: number}
// (`spot`: it is one spot a marker was opened for, not all the map shows)
export type MapArea = {bounds: MapBounds; count: number; place?: string; spot?: boolean}
export type MapControls = {
	map: MapLibreMap
	showAll: () => void
	// The list beside the map (desktop)
	listOpen: boolean
	setListOpen: (open: boolean) => void
}

const PhotosViewContext = createContext<PhotosView | undefined>(undefined)

// View state shared between the actions bar (which sets it) and the listing
// (which reads it): the timeline zoom, the tile size and the search query.
// Tile size is a device preference and lives in localStorage — but only once
// it has been chosen. Until then the size is the device's default, read at
// the time (see TILE_SIZE.initial): a phone opens at three columns and a
// desktop at 180px tiles, and a default that was written back on the first
// render would freeze whichever the first visit happened to be — a desktop
// window narrowed to a phone's width, say — into a choice nobody made.
const TILE_SIZE_STORAGE_KEY = 'photos:tile-size'
function readStoredTileSize() {
	try {
		const stored = localStorage.getItem(TILE_SIZE_STORAGE_KEY)
		const size = stored === null ? Number.NaN : Number(stored)
		return Number.isFinite(size) ? clampTileSize(size) : null
	} catch {
		return null
	}
}
// Typing narrows the grid as it goes, but only once the keys pause for a
// beat: every applied text is a fresh list query, and one per keystroke
// would churn requests for lists nobody sees
const TEXT_APPLY_MS = 250

function useSearchState(): PhotosSearch {
	// A search handed over in the URL (Cmd+K's "Open in Photos") starts the
	// view already narrowed to it
	const [searchParams, setSearchParams] = useSearchParams()
	const handedText = searchParams.get('q') ?? ''
	const [text, setFieldText] = useState(handedText)
	const [tokens, setTokens] = useState<SearchToken[]>([])
	const [open, setOpen] = useState(false)
	const [appliedText, setAppliedText] = useState(handedText.trim())
	// The backend answers one search at a time and cannot be told to drop one,
	// so words that refine a search still on its way wait for its answer, as
	// they do everywhere else (see useSearch), and only the last of them are asked
	const asking = useIsFetching({
		queryKey: SEARCH_QUERY_KEY,
		predicate: ({queryKey}) => {
			const {input} = queryKey[1] as {input: {query: string; scope: string}}
			return input.scope === 'photos' && input.query === appliedText
		},
	})
	const held = asking > 0 && refinesQuery(appliedText, text)
	const typedAt = useRef(0)
	useEffect(() => void (typedAt.current = performance.now()), [text])
	useEffect(() => {
		const trimmed = text.trim()
		if (trimmed === appliedText) return
		// Emptying applies at once — backspacing out of a search should show
		// everything back immediately, and a token consuming the text must not
		// leave the stale words narrowing the grid for a beat
		if (trimmed === '') return setAppliedText('')
		// From the last keystroke, so an answer that lands after the beat lets
		// the words waiting for it go at once
		const due = typedAt.current + TEXT_APPLY_MS + (held ? HOLD_MS : 0)
		const handle = setTimeout(() => setAppliedText(trimmed), Math.max(0, due - performance.now()))
		return () => clearTimeout(handle)
	}, [text, appliedText, held])

	// Emptied, the field stops narrowing in the same step: a token that takes
	// the words' place (see pick in search/index.tsx) is otherwise applied one
	// render before they leave, and Search is asked for the two together,
	// an answer nobody waits for that the real one then queues behind
	const setText = useCallback((text: string) => {
		setFieldText(text)
		if (text.trim() === '') setAppliedText('')
	}, [])

	// Every view starts whole: navigating away drops the search (unless it is
	// the search itself being taken to the library: see `widen`)
	const {pathname} = useLocation()
	const navigate = useNavigate()
	const lastPathname = useRef(pathname)
	const widening = useRef(false)
	useEffect(() => {
		if (lastPathname.current === pathname) return
		lastPathname.current = pathname
		if (widening.current) {
			widening.current = false
			return
		}
		setText('')
		setAppliedText('')
		setTokens([])
		setOpen(false)
	}, [pathname, setText])

	// … and one handed over while already here replaces it. Either way the
	// text leaves the address bar once taken, so Back and a reload don't
	// re-apply it.
	useEffect(() => {
		const handed = searchParams.get('q')
		if (handed === null) return
		// A fresh search: whatever was narrowing the view before (a date, a
		// source, videos only) would hide results the palette just showed
		setText(handed)
		setAppliedText(handed.trim())
		setTokens([])
		setOpen(false)
		const next = new URLSearchParams(searchParams)
		next.delete('q')
		setSearchParams(next, {replace: true})
	}, [searchParams, setSearchParams, setText])

	const addToken = useCallback((token: SearchToken) => {
		setTokens((current) => {
			// The photo/video split has two sides, and the filter takes a single
			// subKind: picking one means not the others
			const rest =
				token.type === 'kind' || token.type === 'subKind'
					? current.filter((existing) => existing.type !== token.type)
					: current
			const already = rest.some((existing) => tokenKey(existing) === tokenKey(token))
			return already ? rest : [...rest, token]
		})
	}, [])
	const removeToken = useCallback((index: number) => setTokens((current) => current.filter((_, i) => i !== index)), [])
	const clear = useCallback(() => {
		setText('')
		setTokens([])
	}, [setText])

	const widen = useCallback(() => {
		widening.current = lastPathname.current !== BASE_ROUTE_PATH
		navigate(BASE_ROUTE_PATH)
	}, [navigate])

	const replace = useCallback(
		(text: string, tokens: SearchToken[]) => {
			setText(text)
			setAppliedText(text.trim())
			setTokens(tokens)
		},
		[setText],
	)

	return useMemo(
		() => ({
			text,
			setText,
			appliedText,
			replace,
			tokens,
			addToken,
			removeToken,
			clear,
			widen,
			open,
			setOpen,
			active: tokens.length > 0 || appliedText !== '',
		}),
		[text, setText, tokens, addToken, removeToken, clear, widen, replace, open, appliedText],
	)
}

export function PhotosViewProvider({children}: {children: React.ReactNode}) {
	const [zoom, setZoom] = useState<Zoom>('months')
	const search = useSearchState()
	const levels = useLevelState(search.active)
	const isMobile = useIsMobile()
	const [chosenTileSize, setChosenTileSize] = useState(readStoredTileSize)
	const tileSize = chosenTileSize ?? defaultTileSize(isMobile)
	const [pageSize] = useState(() => pageSizeFor(tileSize))
	const [tail, setTail] = useState<TimelineTail | null>(null)
	const [grid, setGrid] = useState<GridHandle | null>(null)
	const [section, setSection] = useState<string | null>(null)
	const [mapArea, setMapArea] = useState<MapArea | null>(null)
	const [mapControls, setMapControls] = useState<MapControls | null>(null)
	// Written where the choice is made rather than by an effect watching the
	// size, which would also store the default the first render shows
	const setTileSize = useCallback((size: number, {persist = true}: {persist?: boolean} = {}) => {
		const next = clampTileSize(size)
		setChosenTileSize(next)
		if (!persist) return
		try {
			localStorage.setItem(TILE_SIZE_STORAGE_KEY, String(Math.round(next)))
		} catch {
			// Private mode etc.: the preference just doesn't persist
		}
	}, [])
	const value = useMemo(
		() => ({
			zoom,
			setZoom,
			levels,
			pageSize,
			tail,
			setTail,
			search,
			tileSize,
			setTileSize,
			grid,
			setGrid,
			section,
			setSection,
			mapArea,
			setMapArea,
			mapControls,
			setMapControls,
		}),
		[zoom, levels, pageSize, tail, search, tileSize, setTileSize, grid, section, mapArea, mapControls],
	)
	return <PhotosViewContext value={value}>{children}</PhotosViewContext>
}

// A part of Photos whose word to the rest of it goes through whoever holds
// it: the title it would give the bar, the grid it would publish and where it
// says the eye is are taken by these instead (see the Library's LevelStage,
// which has two levels mounted for a moment and lets only one's stand).
// Everything else is the view as it is.
export type PhotosViewScopeProps = Pick<PhotosView, 'setSection' | 'setGrid'> & {
	travel: LibraryLevel['travel']
	children: React.ReactNode
}
export function PhotosViewScope({setSection, setGrid, travel, children}: PhotosViewScopeProps) {
	const view = usePhotosView()
	const value = useMemo(
		() => ({...view, setSection, setGrid, levels: {...view.levels, travel}}),
		[view, setSection, setGrid, travel],
	)
	return <PhotosViewContext value={value}>{children}</PhotosViewContext>
}

export function usePhotosView() {
	const ctx = useContext(PhotosViewContext)
	if (!ctx) throw new Error('usePhotosView must be used within <PhotosViewProvider />')
	return ctx
}
