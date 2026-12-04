// The read side of Years and Months' covers (see types.ts): the library's
// calendar, and each year's record as its cards show it.

import {useQueryClient, type QueryClient} from '@tanstack/react-query'
import {useCallback, useEffect, useMemo, useSyncExternalStore} from 'react'
import {useTranslation} from 'react-i18next'

import {loadAtlas, locate} from '@/features/photos/components/map/atlas'
import {decodeMapPoints} from '@/features/photos/components/map/points'
import {mineFilter, useOnlyMine} from '@/features/photos/hooks/only-mine'
import type {ItemFilter} from '@/features/photos/hooks/use-items'
import {useLibrarySummary} from '@/features/photos/hooks/use-library'
import {withHttpApiToken} from '@/modules/auth/authorized-url'
import {trpcReact} from '@/trpc/trpc'

import {calendarFor, type LibraryCalendar} from './calendar'
import {CoverEngine, type CoverSources} from './cover-engine'
import {locatedBy} from './places'
import type {YearRecord} from './types'
import {recordOf} from './year-record'

export {coverSlots} from './calendar'
export {reportMissingCover} from './cover-events'
export {watchCoverFocus} from './cover-queue'

// Every card that exists, with its count, from the summary alone: at once,
// and before any cover is known. Undefined until the summary is in.
export function useLibraryCalendar(): LibraryCalendar | undefined {
	const months = useLibrarySummary().data?.months
	return months && calendarFor(months)
}

type Utils = ReturnType<typeof trpcReact.useUtils>

// Where covers are read from in the app
const sourcesOf = (utils: Utils): CoverSources => ({
	// Over the socket, as the lists are. (The plain client is HTTP only: its
	// calls would wait in the browser's six connections with the thumbnails.)
	// Covers are of the library as it is being looked at: without what others
	// share with it, where its owner has chosen that (see useOnlyMine)
	list: (input) => utils.client.photos.items.list.query({...input, filter: {...input.filter, ...mineFilter()}}),
	points: async (filter) => {
		const url = `/api/photos/map/points?filter=${encodeURIComponent(JSON.stringify({...filter, ...mineFilter()}))}`
		// The token every thumbnail on the page is fetched with, asked for once
		const token = () => utils.user.getHttpApiToken.fetch(undefined, {staleTime: Infinity})
		let response = await fetch(withHttpApiToken(url, await token()))
		if (response.status === 401 || response.status === 403) {
			// … unless it has stopped being taken: a new one, once
			await utils.user.getHttpApiToken.invalidate()
			response = await fetch(withHttpApiToken(url, await token()))
		}
		if (!response.ok) throw new Error(`Unable to load map points (${response.status})`)
		return decodeMapPoints(await response.arrayBuffer())
	},
	locate: async () => {
		const atlas = await loadAtlas()
		return (lat, lng) => locatedBy(locate(atlas, lat, lng))
	},
})

// One engine for the app (for each query client, which is the app's one and a
// test's own), made the first time a card asks
const engines = new WeakMap<QueryClient, CoverEngine>()

function engineFor(queryClient: QueryClient, utils: Utils, userId: string | undefined) {
	let engine = engines.get(queryClient)
	if (!engine) {
		let storage: Storage | undefined
		try {
			storage = window.localStorage
		} catch {
			// No storage to be had (a locked-down browser): covers last the session
		}
		engine = new CoverEngine(sourcesOf(utils), {storage, userId})
		engines.set(queryClient, engine)
	}
	return engine
}

// Lets go of a query client's engine (a test's, when it is done with it)
export function forgetCoverEngine(queryClient: QueryClient) {
	engines.get(queryClient)?.dispose()
	engines.delete(queryClient)
}

// The record of one year: always there (the calendar's counts at first, or
// what was kept from the last visit), and filled in as its reads come back.
// Asking is what has the year read, and kept fresh while it is asked for;
// `enabled: false` only reads what is known. `base` narrows what covers are
// picked from (the Library's is everything).
export function useYearRecord(year: number, options: {enabled?: boolean; base?: ItemFilter} = {}): YearRecord {
	const {enabled = true} = options
	const queryClient = useQueryClient()
	const utils = trpcReact.useUtils()
	const userId = trpcReact.user.get.useQuery().data?.userId
	// Covers are kept for whose library it is and how it is looked at: with
	// what others share or without, each has its own, and going from one to
	// the other lets go of every read under way and chooses them all again
	const [onlyMine] = useOnlyMine()
	const viewer = userId !== undefined && onlyMine ? `${userId}:mine` : userId
	const engine = engineFor(queryClient, utils, viewer)
	const summary = useLibrarySummary().data
	const calendar = summary && calendarFor(summary.months)
	const favorites = summary?.counts.favorites
	const {i18n} = useTranslation()

	// A base is what it holds, however often it is made anew
	const baseKey = JSON.stringify(options.base ?? {})
	const base = useMemo(() => JSON.parse(baseKey) as ItemFilter, [baseKey])

	useEffect(() => engine.setUser(viewer), [engine, viewer])
	useEffect(() => {
		if (calendar) engine.setCalendar(calendar, favorites ?? 0)
	}, [engine, calendar, favorites])

	// A year is read for the account it belongs to, once the library is known to have it
	const calendarYear = calendar?.years.find((entry) => entry.year === year)
	const readable = enabled && userId !== undefined && calendarYear !== undefined
	useEffect(() => (readable ? engine.watch(year, base) : undefined), [engine, readable, year, base])

	const subscribe = useCallback((listener: () => void) => engine.subscribe(year, base, listener), [engine, year, base])
	const covers = useSyncExternalStore(subscribe, () => engine.read(year, base))

	return useMemo(() => recordOf(year, calendarYear, covers, i18n.language), [year, calendarYear, covers, i18n.language])
}
