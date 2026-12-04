import {useQueryClient, type InfiniteData, type Query} from '@tanstack/react-query'
import {useEffect, useRef} from 'react'

import {notifyCoverChange} from '@/features/photos/components/timeline-cards/cover-events'
import {moveActivity} from '@/features/photos/hooks/move-activity'
import {isUniformList, ITEMS_LIST_KEY, type ItemFilter, type ItemsPage} from '@/features/photos/hooks/use-items'
import {MAP_POINTS_KEY} from '@/features/photos/hooks/use-map-points'
import {SEARCH_QUERY_KEY, type SearchStatus} from '@/features/photos/hooks/use-search'
import {trpcReact, type RouterOutput} from '@/trpc/trpc'

// tRPC's mutation-key prefix for every change to people (rename, merge, hide, …)
const PEOPLE_MUTATION_KEY = [['photos', 'people']] as const

type LibraryStatus = RouterOutput['photos']['library']['status']

// A list with this many pages or fewer is cheap to refresh in place; deeper
// lists are only marked stale, so a scrolled-deep user isn't hit with dozens
// of page refetches because a file changed somewhere. So is one holding the
// larger pages a jump along the rail splices in, however few: refetched, it
// would come back shorter than it was (see "Keeping a list up to date" in
// use-items.ts).
const REFETCH_IN_PLACE_MAX_PAGES = 3

// The map's points are every located item, the heaviest read Photos has. They
// are refreshed at once after a quiet spell, and at most this often while the
// library keeps changing — an import changes it every second for hours.
const MAP_POINTS_REFRESH_MS = 10_000

// A ranked search has Search read its words with a model for every page on
// screen, and is paced the same way: asked again on every change, it was
// answering for the whole of an import or of the library being read.
const SEARCH_REFRESH_MS = 10_000

// People are read from every face the library has: who is listed, and who
// "Is this also…?" is asked of. While the library is first read, faces are
// given to people every couple of seconds for hours, and reading people again
// each time kept one of the device's index readers busy for as long. They are
// paced like the map's points, and left alone for this many times as long as
// the last read of them took when that is longer: reads that grow with the
// library keep to a share of a reader's time, however long they come to take.
// Never for longer than `atMost`, though: a read that was out while the
// computer slept took hours by the clock.
const PEOPLE_REFRESH_MS = 10_000
const PEOPLE_REST = {times: 20, atMost: 5 * 60_000}

// A refresh run at once after a quiet spell, and at most every `everyMs`
// while it keeps being asked for. One that hands back its reads is not run
// again until they are in, and then not for `rest.times` times as long as
// they took, up to `rest.atMost`.
type Paced = {nextAt: number; timer?: ReturnType<typeof setTimeout>; reading?: Promise<unknown>; asked?: boolean}
function refreshPaced(
	paced: Paced,
	everyMs: number,
	refresh: () => void | Promise<unknown>,
	rest = {times: 0, atMost: 0},
) {
	// Asked for while its reads are out: once more when they are in
	if (paced.reading) paced.asked = true
	if (paced.reading || paced.timer) return
	const run = () => {
		paced.timer = undefined
		const started = Date.now()
		paced.nextAt = started + everyMs
		const reads = refresh()
		if (!reads) return
		paced.reading = reads
			.catch(() => undefined)
			.then(() => {
				paced.reading = undefined
				paced.nextAt = Math.max(paced.nextAt, Date.now() + Math.min(rest.times * (Date.now() - started), rest.atMost))
				const asked = paced.asked
				paced.asked = false
				if (asked) refreshPaced(paced, everyMs, refresh, rest)
			})
	}
	const wait = paced.nextAt - Date.now()
	if (wait > 0) paced.timer = setTimeout(run, wait)
	else run()
}

// Whether a list, or a map, is of the pictures someone is in: the only ones
// that faces given to people change. (A list's filter is the input of its
// tRPC key; a map's points are keyed by theirs.)
const showsPeople = ({queryKey}: Pick<Query, 'queryKey'>) => {
	const key = queryKey[1] as {input?: {filter?: ItemFilter}; filter?: ItemFilter} | undefined
	return ((key?.input?.filter ?? key?.filter)?.personIds?.length ?? 0) > 0
}

// One subscription group for the whole Photos surface. Indexing snapshots go
// straight into the status cache; `photos:change` covers library mutations,
// indexed filesystem changes, and enrichment. Raw Files events also include
// constant app activity, which must not trigger expensive Photos queries.
//
// A change that is only to people (faces the models found, given to people)
// leaves the library as it was: what says who is in the pictures is read
// again, and the library's counts, sources, albums and other lists are not.
export function usePhotosEvents() {
	const utils = trpcReact.useUtils()
	const queryClient = useQueryClient()
	const timerRef = useRef<ReturnType<typeof setTimeout>>(undefined)
	const indexingVersionRef = useRef(0)
	// `library` is whether a change waiting to be refreshed was to more than people
	const refreshRef = useRef({running: false, pending: false, library: false, mounted: true})
	const mapPointsRef = useRef<Paced>({nextAt: 0})
	const searchesRef = useRef<Paced>({nextAt: 0})
	const peopleRef = useRef<Paced>({nextAt: 0})
	const peopleMapPointsRef = useRef<Paced>({nextAt: 0})

	// `ofPeople` for faces given to people: only a map of someone's pictures
	// has new points, and it keeps a pace of its own
	const mapPoints = (ofPeople: boolean) => ({
		paced: ofPeople ? peopleMapPointsRef.current : mapPointsRef.current,
		query: {queryKey: MAP_POINTS_KEY, ...(ofPeople ? {predicate: showsPeople} : {})},
	})
	const refreshMapPoints = (ofPeople = false) => {
		const {paced, query} = mapPoints(ofPeople)
		refreshPaced(paced, MAP_POINTS_REFRESH_MS, () => {
			// A read already under way may predate the change: this replaces it
			void queryClient.invalidateQueries(query)
		})
	}

	// A ranked search is one request a page: the one on screen is asked again,
	// the rest wait stale for whoever shows them next
	const refreshSearches = () =>
		refreshPaced(searchesRef.current, SEARCH_REFRESH_MS, () => {
			// A delete or restore of this session's own began while this waited
			// its turn: the search is asked once it has finished, not for the
			// items it is still taking away
			if (moveActivity.isRunning()) return
			for (const query of queryClient.getQueryCache().findAll({queryKey: SEARCH_QUERY_KEY})) {
				if (query.isActive()) void query.fetch(undefined, {cancelRefetch: false}).catch(() => undefined)
			}
		})

	// People are left alone while a change to them of this session's own is on
	// its way: read now, they could come back as they were before it and undo
	// on screen what it has already shown. The change reads them itself once
	// it has settled.
	const peopleChanging = () => queryClient.isMutating({mutationKey: PEOPLE_MUTATION_KEY}) > 0
	const refreshPeople = () => {
		if (peopleChanging()) return
		refreshPaced(
			peopleRef.current,
			PEOPLE_REFRESH_MS,
			() => {
				// … or a delete or restore, whose own events ask again once it has finished
				if (peopleChanging() || moveActivity.isRunning()) return
				return Promise.all([
					utils.photos.people.invalidate(undefined, undefined, {cancelRefetch: false}),
					utils.photos.hidden.people.invalidate(undefined, undefined, {cancelRefetch: false}),
				])
			},
			PEOPLE_REST,
		)
	}

	const refreshSoon = () => {
		const refresh = refreshRef.current
		if (!refresh.mounted) return
		refresh.pending = true
		// A delete or restore of this session's own is still being carried out,
		// and these are its own events: the library is read once it has finished
		// (see move-activity.ts), not from half-way through
		if (moveActivity.isRunning()) return
		if (refresh.running || timerRef.current) return
		timerRef.current = setTimeout(async () => {
			timerRef.current = undefined
			// … including one that began while this refresh was waiting its turn
			if (moveActivity.isRunning()) return
			refresh.running = true
			// Consume only events already scheduled. Changes received while waiting
			// must survive: a newly mounted filter can start a read outside the snapshot.
			refresh.pending = false
			const library = refresh.library
			refresh.library = false
			try {
				// A read started before this event can still return older data. Wait
				// for it before invalidating, so the change gets a fresh request.
				const inFlight = queryClient
					.getQueryCache()
					.findAll({queryKey: [['photos']]})
					.filter((query) => query.state.fetchStatus === 'fetching')
					.flatMap((query) => (query.promise ? [query.promise] : []))
				if (inFlight.length > 0) await Promise.allSettled(inFlight)
				if (!refresh.mounted) return
				if (moveActivity.isRunning()) {
					refresh.pending = true
					refresh.library ||= library
					return
				}
				// Queries share the file-index worker with thumbnail resolution. Let
				// in-flight reads finish, and coalesce changes during a slow refresh
				// into one follow-up instead of canceling and enqueueing more reads.
				const options = {cancelRefetch: false}
				refreshMapPoints(!library)
				refreshPeople()
				const requests: Promise<unknown>[] = [
					...(library
						? [
								utils.photos.library.summary.invalidate(undefined, undefined, options),
								utils.photos.sources.invalidate(undefined, undefined, options),
								utils.photos.albums.invalidate(undefined, undefined, options),
							]
						: []),
					utils.photos.items.get.invalidate(undefined, undefined, options),
					// Only faces given to people: the lists they change are someone's pictures
					queryClient.invalidateQueries({
						queryKey: ITEMS_LIST_KEY,
						refetchType: 'none',
						...(library ? {} : {predicate: showsPeople}),
					}),
					queryClient.invalidateQueries({queryKey: SEARCH_QUERY_KEY, refetchType: 'none'}),
				]
				// Refetch shallow lists that something is showing; leave deep ones
				// stale for their next mount. (Showing, not merely subscribed to: the
				// command palette keeps a list of its own under this key while it is
				// closed, and a change a second for the length of an import was a
				// request a second for results nobody was looking at.)
				for (const query of queryClient.getQueryCache().findAll({queryKey: ITEMS_LIST_KEY})) {
					const pages = (query.state.data as InfiniteData<ItemsPage> | undefined)?.pages.length ?? 0
					if (
						pages <= REFETCH_IN_PLACE_MAX_PAGES &&
						isUniformList(query) &&
						query.isActive() &&
						(library || showsPeople(query))
					) {
						requests.push(query.fetch(undefined, options))
					}
				}
				refreshSearches()
				await Promise.allSettled(requests)
			} finally {
				refresh.running = false
				if (refresh.pending) refreshSoon()
			}
		}, 1000)
	}
	// A change to refresh for: to the library, unless it is `only` to people
	const schedule = (only?: 'people') => {
		if (!only) refreshRef.current.library = true
		refreshSoon()
	}

	useEffect(() => {
		refreshRef.current.mounted = true
		// The refresh held back while a delete or restore ran
		const stopListening = moveActivity.onIdle(() => {
			if (refreshRef.current.pending) refreshSoon()
		})
		return () => {
			stopListening()
			refreshRef.current.mounted = false
			refreshRef.current.pending = false
			refreshRef.current.library = false
			clearTimeout(timerRef.current)
			timerRef.current = undefined
			// A refresh of the map's points still to come is owed: they are only
			// marked stale, for the map to fetch when it is next opened
			for (const {paced, query} of [mapPoints(false), mapPoints(true)]) {
				if (!paced.timer) continue
				clearTimeout(paced.timer)
				paced.timer = undefined
				void queryClient.invalidateQueries({...query, refetchType: 'none'})
			}
			// … and a search's is already marked stale
			clearTimeout(searchesRef.current.timer)
			searchesRef.current.timer = undefined
			// People's is owed too, whether it waits its turn or for reads still
			// out. Those are let in first: arriving, they would call people fresh.
			const people = peopleRef.current
			if (people.timer || people.asked) {
				clearTimeout(people.timer)
				people.timer = undefined
				people.asked = false
				const stale = () => {
					void utils.photos.people.invalidate(undefined, {refetchType: 'none'})
					void utils.photos.hidden.people.invalidate(undefined, {refetchType: 'none'})
				}
				if (people.reading) void people.reading.then(stale)
				else stale()
			}
		}
	}, [])

	trpcReact.eventBus.listen.useSubscription(
		{event: 'photos:indexing-progress'},
		{
			onData: (state) => {
				const version = ++indexingVersionRef.current
				const nextState = state as LibraryStatus
				// An event can overtake the initial status query. Cancel that older
				// response before publishing the authoritative streamed snapshot.
				void utils.photos.library.status.cancel().then(() => {
					if (version === indexingVersionRef.current) {
						const previousState = utils.photos.library.status.getData()
						utils.photos.library.status.setData(undefined, nextState)
						// A reconnect can seed ready after its matching photos:change was
						// missed. Reuse the bounded list refresh instead of refetching every
						// page of a deep timeline.
						if (nextState.phase === 'ready' && previousState && previousState.phase !== 'ready') schedule()
					}
				})
			},
			onError: (err) => console.error('eventBus.listen(photos:indexing-progress)', err),
		},
	)

	// How far Search has read the library: the People page's progress and the
	// "warming up" note follow it live
	trpcReact.eventBus.listen.useSubscription(
		{event: 'search:indexing-progress'},
		{
			onData: (status) => utils.search.status.setData(undefined, status as SearchStatus),
			onError: (err) => console.error('eventBus.listen(search:indexing-progress)', err),
		},
	)

	// Whether the change subscription has started before: a later start is the
	// socket back after a gap
	const subscribedRef = useRef(false)
	trpcReact.eventBus.listen.useSubscription(
		{event: 'photos:change'},
		{
			onStarted: () => {
				// Refresh details after subscribing to catch changes missed while Photos was closed.
				// Cancel older reads first so late responses cannot restore stale cached details.
				void utils.photos.items.get.cancel().then(() => utils.photos.items.get.invalidate())
				// The map's points too, which wait for change events rather than going
				// stale: refetched if the map is up (a read it has just begun is new
				// enough), otherwise left stale for when it is
				void queryClient.invalidateQueries({queryKey: MAP_POINTS_KEY}, {cancelRefetch: false})
				// Changes while the socket was down were never heard, and the lists
				// are nobody else's to refresh: the same bounded refresh one change
				// would have brought
				if (subscribedRef.current) {
					schedule()
					// … and the covers of Years and Months, which keep themselves:
					// every year on screen is read again, the rest when next seen
					notifyCoverChange({type: 'reconnect'})
				}
				subscribedRef.current = true
			},
			onData: (change) => {
				const {only} = change as {only?: 'people'}
				schedule(only)
				// Covers follow the summary's counts, which the refresh above
				// brings; this is for the ones whose last read failed
				if (!only) notifyCoverChange({type: 'library'})
			},
			onError: (err) => console.error('eventBus.listen(photos:change)', err),
		},
	)
}
