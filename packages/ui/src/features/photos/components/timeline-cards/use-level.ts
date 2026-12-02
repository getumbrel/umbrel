import {useCallback, useEffect, useMemo, useRef, useState} from 'react'
import {useLocation, useNavigate, useSearchParams} from 'react-router-dom'

import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {
	AT_PARAM,
	DEFAULT_LEVEL,
	LEVEL_PARAM,
	LEVEL_STORAGE_KEY,
	levelSearch,
	parseAt,
	parseLevel,
	type At,
} from '@/features/photos/components/timeline-cards/level'
import type {Level} from '@/features/photos/components/timeline-cards/types'
import {BASE_ROUTE_PATH} from '@/features/photos/constants'

// The moment of the library a level is showing: the month at the top of what
// the eye can see; in the grid how far through that month, and in the card
// views where they are scrolled to
export type Focus = {
	month: MonthKey
	fraction?: number
	scrollTop?: number
	// (The grid: exactly where it is scrolled to, and what it is laid out as)
	exact?: {scrollTop: number; shape: string}
	// The level it was read from, where that is known: the one on screen,
	// which is not the one last chosen while one level gives way to another
	level?: Level
}

// What travels with a change of level, between the view that is left and the
// one that arrives. None of it is drawn, so none of it is state: the view on
// screen writes where it is, the bar and the cards write where they are
// sending the eye, and the stage reads both as it swaps the views.
export type LevelTravel = {
	// The view on screen, asked where the eye is (null when none is)
	focus: (() => Focus | undefined) | null
	// Where the level chosen from the bar should open: on the time left behind
	anchor: {level: Level; focus: Focus; from: Level} | null
	// The card that was pressed, in the window's px: what the next level opens out of
	origin: {x: number; y: number} | null
	// Where each level was when it was last left: a level come back to at the
	// time it showed then is put back exactly as it was
	memory: Partial<Record<Level, Focus>>
	// … and where the cards of each history entry were scrolled to, for Back
	entries: Map<string, number>
	// … and where the grid of each was, when it was left
	grids: Map<string, Focus>
}

export type LibraryLevel = {
	// The level the Library is at: what the address says, or with none what
	// was last chosen
	level: Level
	// The year or month the address opens on
	at: At | undefined
	// Chosen from the bar: remembered, and the address left clean
	setLevel: (level: Level) => void
	// A card's address: its level with the year or month it opens on
	hrefTo: (level: Level, at: At) => string
	// A card was opened: a new history entry, which Back returns from
	open: (level: Level, at: At, origin?: {x: number; y: number}) => void
	travel: LevelTravel
}

// Where the cards of each history entry were scrolled to is kept for the
// tab, so that Back finds them there after a reload too (an entry keeps its
// key through one). The most recent of them: a tab's history is not long.
// Not the entry a tab was opened on, though: every page opened afresh has the
// same key for its first entry, and what one of them was scrolled to is not
// where the next should open.
const ENTRIES_STORAGE_KEY = 'photos:level-entries'
const ENTRIES_KEPT = 60
const FIRST_ENTRY = 'default:'

function readEntries(): Map<string, number> {
	try {
		const kept = JSON.parse(sessionStorage.getItem(ENTRIES_STORAGE_KEY) ?? '[]') as unknown
		if (!Array.isArray(kept)) return new Map()
		return new Map(
			kept.filter(
				(entry): entry is [string, number] =>
					Array.isArray(entry) &&
					typeof entry[0] === 'string' &&
					typeof entry[1] === 'number' &&
					!entry[0].startsWith(FIRST_ENTRY),
			),
		)
	} catch {
		return new Map()
	}
}

function writeEntries(entries: ReadonlyMap<string, number>) {
	try {
		const kept = [...entries].filter(([key]) => !key.startsWith(FIRST_ENTRY)).slice(-ENTRIES_KEPT)
		sessionStorage.setItem(ENTRIES_STORAGE_KEY, JSON.stringify(kept))
	} catch {
		// Private mode etc.: Back after a reload lands on the year or month, not the row
	}
}

function readRemembered(): Level {
	try {
		return parseLevel(localStorage.getItem(LEVEL_STORAGE_KEY)) ?? DEFAULT_LEVEL
	} catch {
		return DEFAULT_LEVEL
	}
}

// The Library's level: read from the address when it names one, remembered
// otherwise (see level.ts). `searching` says a search is narrowing what
// Photos shows.
export function useLevelState(searching: boolean): LibraryLevel {
	const [searchParams] = useSearchParams()
	const navigate = useNavigate()
	const location = useLocation()
	const [remembered, setRemembered] = useState(readRemembered)
	const said = parseLevel(searchParams.get(LEVEL_PARAM))
	// A link to one photo (⌘K's, or one kept from before) opens the photo over
	// the Library, with no word on the level. A photo is among the photos: the
	// grid is what stands behind it, brings its stretch of the timeline up and
	// gives it a tile to fly home to, whatever level was last chosen. The
	// address is told so (below), as when a card is opened: closing the photo
	// leaves the Library on its photos there, the remembered level is not
	// changed, and Back goes to wherever the link was followed from.
	const linked = said === undefined && remembered !== 'days' && searchParams.get('dialog') === 'photos-item'
	const level = said ?? (linked ? 'days' : remembered)
	const atParam = searchParams.get(AT_PARAM)
	const at = useMemo(() => parseAt(atParam), [atParam])
	const [entries] = useState(readEntries)
	const travel = useRef<LevelTravel>({
		focus: null,
		anchor: null,
		origin: null,
		memory: {},
		entries,
		grids: new Map(),
	}).current
	// (Written as the page is left, not as it is scrolled)
	useEffect(() => {
		const keep = () => writeEntries(travel.entries)
		window.addEventListener('pagehide', keep)
		return () => {
			window.removeEventListener('pagehide', keep)
			keep()
		}
	}, [travel])
	// (On the Library's own page, and not while it is searched or handed a
	// search: results are a grid whatever the level, and clearing a search
	// brings the chosen level back)
	const here = location.pathname.replace(/\/$/, '') === BASE_ROUTE_PATH && !searching && !searchParams.has('q')
	useEffect(() => {
		if (linked && here) navigate({search: levelSearch(location.search, 'days')}, {replace: true})
	}, [linked, here, location.search, navigate])
	const latest = useRef({level, search: location.search})
	// (An address on its way is on its way until the address has changed)
	const opening = useRef<string | null>(null)
	if (latest.current.search !== location.search) opening.current = null
	latest.current = {level, search: location.search}

	const setLevel = useCallback(
		(next: Level) => {
			const {level: from, search} = latest.current
			const focus = travel.focus?.()
			const seen = focus?.level ?? from
			if (focus) travel.memory[seen] = focus
			travel.anchor = focus && next !== from ? {level: next, focus, from: seen} : null
			travel.origin = null
			setRemembered(next)
			try {
				localStorage.setItem(LEVEL_STORAGE_KEY, next)
			} catch {
				// Private mode etc.: the level just isn't remembered
			}
			const clean = levelSearch(search)
			if (clean !== search) navigate({search: clean}, {replace: true})
		},
		[navigate, travel],
	)

	const hrefTo = useCallback((to: Level, at: At) => `${BASE_ROUTE_PATH}${levelSearch('', to, at)}`, [])

	const open = useCallback(
		(to: Level, at: At, origin?: {x: number; y: number}) => {
			// Where it already is, or is already going: a second entry for the
			// same place would be a Back that changes nothing
			const search = levelSearch(latest.current.search, to, at)
			if (search === latest.current.search || search === opening.current) return
			opening.current = search
			const focus = travel.focus?.()
			if (focus) travel.memory[focus.level ?? latest.current.level] = focus
			travel.anchor = null
			travel.origin = origin ?? null
			navigate({pathname: BASE_ROUTE_PATH, search})
		},
		[navigate, travel],
	)

	return useMemo(() => ({level, at, setLevel, hrefTo, open, travel}), [level, at, setLevel, hrefTo, open, travel])
}
