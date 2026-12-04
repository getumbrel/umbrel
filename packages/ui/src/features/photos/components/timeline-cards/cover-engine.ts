// Works out the covers of Years and Months and keeps them: runs each year's
// reads (see cover-plan.ts), turns what they bring into covers
// (cover-score.ts) and places (places.ts), and holds the result for as long
// as the session lasts, and between visits (cover-store.ts).
//
// It is a store of its own, outside the query cache and outside the item
// lists' key in particular. Under that key a year's covers would be refetched
// on every change event (a hundred and fifty cards, once a second, for the
// length of an import) and the lists' own edits would trip over them (see
// useItemCache in use-items.ts, which takes every query there for a list of
// pages). Here a year is read when a card first asks for it and again only
// when something says it has changed:
//
// - its months' counts in the library summary, or the library's count of
//   favourites, are no longer what its covers were made from;
// - this session favourited, deleted or restored one of its photos (which
//   also changes the card at once, before anything is read);
// - the socket came back after a gap.
//
// And then only while one of its cards is on screen, and at most once every
// ten seconds: an import that changes the library every second is one small
// refresh every ten for the year it lands in, and nothing for the rest. A
// cover that has been shown is kept through all of it (see stickyPick), so
// an import changes numbers on a card, not its picture.

import {monthKeyFor, monthKeyOf, yearOf, type MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'
import {moveActivity} from '@/features/photos/hooks/move-activity'
import type {Item, ItemFilter, ItemsPage} from '@/features/photos/hooks/use-items'

import {countsKey, type CalendarYear, type LibraryCalendar} from './calendar'
import {onCoverChange, type CoverChange} from './cover-events'
import {
	byMonth,
	FAVOURITES_PAGE,
	FAVOURITES_PAGES,
	favouritesFilter,
	MONTH_PAGE,
	monthFilter,
	planYear,
	pointsFilter,
	videoCounts,
	VIDEOS_PAGE,
	videosFilter,
	WINDOWS_PAGE,
	windowsFilter,
	within,
} from './cover-plan'
import {CoverQueue, DROPPED} from './cover-queue'
import {
	coverOf,
	monthPick,
	pickWithout,
	scoreOf,
	stickyCovers,
	stickyPick,
	type MonthPick,
	type YearMonth,
} from './cover-score'
import {NO_COVERS, readCovers, writeCovers, type YearCovers} from './cover-store'
import {createNamer, monthPlace, placesOf, storyPlaces, type Locate} from './places'

// The map's points for a year, as far as covers read them
export type CoverPoints = {
	count: number
	lat: ArrayLike<number>
	lng: ArrayLike<number>
	takenAt: ArrayLike<number>
	id: (index: number) => string
}

// Where the engine reads from. The app gives it the socket's list call, the
// map's points and the atlas (see use-year-record.ts); a test gives it fakes.
export type CoverSources = {
	list: (input: {filter: ItemFilter; limit: number; cursor?: string}) => Promise<ItemsPage>
	points: (filter: ItemFilter) => Promise<CoverPoints>
	// The atlas, as a way to place a point. Rejects when it cannot be had.
	locate: () => Promise<Locate>
}

// A year is read again at most this often while it keeps changing, as the
// map's points are (see use-photos-events.ts)
const REFRESH_MS = 10_000
// … and less often the longer it keeps changing (an import of an old library
// touches every year on screen, for hours): twice as long each time, up to this
const REFRESH_MAX_MS = 60_000
// A read that failed is tried again after this long, then twice as long, up to this
const RETRY_MS = 10_000
const RETRY_MAX_MS = 60_000
// … or up to this, when all that failed is what a card can do without (where
// the year went, how many of it are videos): its covers are on screen, and a
// map that is down stays down for a while
const RETRY_LESSER_MAX_MS = 600_000
// A change made here reaches storage this long after the last of them
const SAVE_MS = 500

// A year's covers as a card reads them: what is known, and whether a read has finished
export type YearState = YearCovers & {settled: boolean}

type Year = {
	year: number
	base: ItemFilter
	baseKey: string
	covers: YearState
	// How many favourites the library held when the covers were made, moved
	// along with the favourites this session has made in other years: what
	// the library's count is checked against. (Kept beside the covers, not in
	// them: a card has nothing to redraw when it moves.)
	favorites?: number
	watchers: number
	listeners: Set<() => void>
	running: boolean
	// Something said it changed, beyond what the counts show
	dirty: boolean
	fails: number
	// How many reads in a row found it changed again since the one before
	changing: number
	// Months whose cover was unfavourited here: picked afresh by the next read
	released: Set<MonthKey>
	// When it may next be read
	nextAt: number
	timer?: ReturnType<typeof setTimeout>
}

const LIBRARY = '{}'
const stateKey = (baseKey: string, year: number) => `${baseKey}\n${year}`
const EMPTY_PAGE: ItemsPage = {items: [], total: 0}

type Options = {
	storage?: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
	userId?: string
	now?: () => number
	queue?: CoverQueue
	refreshMs?: number
}

export class CoverEngine {
	#sources: CoverSources
	#storage: Options['storage']
	#userId: string | undefined
	#now: () => number
	#queue: CoverQueue
	#refreshMs: number
	#years = new Map<string, Year>()
	#calendar: LibraryCalendar | undefined
	#favorites = 0
	// Years waiting for a delete or a restore of this session's own to finish
	#held = new Set<Year>()
	// Photos a card found it could not show (see reportMissingCover). None is
	// picked again this session, whatever a list says of it: one that is
	// listed but cannot be drawn would otherwise come straight back to the
	// card that had just let it go.
	#missing = new Set<string>()
	#namer: Promise<ReturnType<typeof createNamer>> | undefined
	#saveTimer: ReturnType<typeof setTimeout> | undefined
	#stop: Array<() => void>

	constructor(sources: CoverSources, {storage, userId, now = Date.now, queue, refreshMs = REFRESH_MS}: Options = {}) {
		this.#sources = sources
		this.#storage = storage
		this.#now = now
		this.#queue = queue ?? new CoverQueue()
		this.#refreshMs = refreshMs
		this.#stop = [
			onCoverChange((change) => this.#heard(change)),
			// Nothing is read from a library half-way through a delete (see move-activity.ts)
			moveActivity.onIdle(() => {
				const held = [...this.#held]
				this.#held.clear()
				for (const year of held) this.#schedule(year)
			}),
		]
		this.setUser(userId)
	}

	dispose() {
		for (const stop of this.#stop) stop()
		clearTimeout(this.#saveTimer)
		for (const year of this.#years.values()) clearTimeout(year.timer)
	}

	// Whose covers these are. What was kept for them between visits is here
	// from this call on; another account's is let go.
	setUser(userId: string | undefined) {
		if (userId === this.#userId) return
		this.#userId = userId
		const kept = userId === undefined ? new Map<number, YearCovers>() : readCovers(this.#storage, userId)
		for (const state of this.#years.values()) {
			state.dirty = false
			state.fails = 0
			state.changing = 0
			state.released.clear()
			state.nextAt = 0
			state.favorites = undefined
			this.#set(state, {...NO_COVERS, settled: false})
		}
		for (const [year, covers] of kept) {
			const state = this.#year(year, {})
			state.favorites = covers.built?.favorites
			this.#set(state, {...covers, settled: true})
		}
		for (const state of this.#years.values()) this.#schedule(state)
	}

	// The library's calendar and its count of favourites, whenever the summary
	// changes: what every year's covers are checked against
	setCalendar(calendar: LibraryCalendar, favorites: number) {
		if (calendar === this.#calendar && favorites === this.#favorites) return
		this.#calendar = calendar
		this.#favorites = favorites
		for (const year of this.#years.values()) this.#schedule(year)
	}

	// A card that shows this year is on screen: its covers are read if they
	// are not known or have gone stale, and kept fresh until the last such
	// card has gone. Returns the way to say it has.
	watch(year: number, base: ItemFilter = {}) {
		const state = this.#year(year, base)
		state.watchers++
		this.#schedule(state)
		let watching = true
		return () => {
			if (!watching) return
			watching = false
			state.watchers--
			if (state.watchers > 0) return
			// A stale year off screen stays stale: it is read when it is next seen
			clearTimeout(state.timer)
			state.timer = undefined
			this.#held.delete(state)
		}
	}

	subscribe(year: number, base: ItemFilter, listener: () => void) {
		const state = this.#year(year, base)
		state.listeners.add(listener)
		return () => {
			state.listeners.delete(listener)
		}
	}

	// What is known of a year now. The same object until something about it changes.
	read(year: number, base: ItemFilter = {}): YearState {
		return this.#year(year, base).covers
	}

	#year(year: number, base: ItemFilter) {
		const baseKey = JSON.stringify(base)
		const key = stateKey(baseKey, year)
		let state = this.#years.get(key)
		if (!state) {
			state = {
				year,
				base,
				baseKey,
				covers: {...NO_COVERS, settled: false},
				watchers: 0,
				listeners: new Set(),
				running: false,
				dirty: false,
				fails: 0,
				changing: 0,
				released: new Set(),
				nextAt: 0,
			}
			this.#years.set(key, state)
		}
		return state
	}

	// What a read brought, less what a card has found it cannot show
	#showable(items: readonly Item[]) {
		return this.#missing.size > 0 ? items.filter(({id}) => !this.#missing.has(id)) : items
	}

	#calendarYear = (year: number): CalendarYear | undefined => this.#calendar?.years.find((entry) => entry.year === year)

	#set(state: Year, covers: YearState) {
		state.covers = covers
		for (const listener of [...state.listeners]) listener()
	}

	#change(state: Year, change: (covers: YearState) => YearState) {
		const changed = change(state.covers)
		if (changed !== state.covers) this.#set(state, changed)
	}

	// Whether a year's covers are not (or no longer) those of the library as it is
	#stale(state: Year) {
		const calendar = this.#calendarYear(state.year)
		if (!calendar) return false
		const {built} = state.covers
		if (!built || state.dirty) return true
		return (
			state.favorites !== this.#favorites ||
			countsKey(calendar.months) !== countsKey([...built.counts].map(([key, count]) => ({key, count})))
		)
	}

	// The months of a year with their covers, as the year's three are picked from
	#months(year: number, picks: ReadonlyMap<MonthKey, MonthPick>): YearMonth[] {
		return (this.#calendarYear(year)?.months ?? []).map(({key, count}) => ({key, count, pick: picks.get(key)}))
	}

	// A year's covers with its months' picks changed: the year's three are
	// picked again around what the card shows. They are picked in full once
	// every month has its cover, or the reads have done what they can.
	#picked(state: Year, covers: YearState, picks: ReadonlyMap<MonthKey, MonthPick>, done = covers.settled): YearState {
		const months = this.#months(state.year, picks)
		const complete = done || months.every(({pick}) => pick)
		return {...covers, picks, covers: stickyCovers(covers.covers, months, complete)}
	}

	// Reads a year if it is stale and a card of it is on screen: now, or when
	// it next may be
	#schedule(state: Year) {
		if (state.watchers === 0 || state.timer !== undefined || state.running || !this.#stale(state)) return
		if (moveActivity.isRunning()) {
			this.#held.add(state)
			return
		}
		const wait = state.nextAt - this.#now()
		if (wait > 0) {
			state.timer = setTimeout(() => {
				state.timer = undefined
				this.#schedule(state)
			}, wait)
			return
		}
		void this.#run(state)
	}

	async #run(state: Year) {
		const calendar = this.#calendarYear(state.year)
		if (!calendar) return
		const {year, base} = state
		const userId = this.#userId
		state.running = true
		// Whether it had been free to be read for a while before something asked
		// for this: a change of its own, then, and not one more of a run of them
		const rested = this.#now() - state.nextAt >= this.#refreshMs
		// (kept if the run comes to nothing: what said so has not been answered)
		const wasDirty = state.dirty
		state.dirty = false
		// What a run learns is the account's it began under
		const change = (update: (covers: YearState) => YearState) => {
			if (userId === this.#userId) this.#change(state, update)
		}
		const months = calendar.months
		const counts = new Map(months.map(({key, count}) => [key, count]))
		const favorites = this.#favorites
		// What the covers on the card were made from: a month that has since
		// lost photos may have lost its cover among them
		const before = state.covers.built?.counts
		const shrunk = (key: MonthKey) => (before?.get(key) ?? 0) > (counts.get(key) ?? 0)

		const read = <T>(lane: 'list' | 'points', send: () => Promise<T>) =>
			this.#queue.run(lane, {at: monthKeyFor(year, 7), wanted: () => state.watchers > 0, send})
		const list = (filter: ItemFilter | undefined, limit: number, cursor?: string) =>
			filter ? read('list', () => this.#sources.list({filter, limit, cursor})) : Promise.resolve(EMPTY_PAGE)
		// A read nobody wants any more ends the whole run; one that merely
		// failed is something its caller can do without
		const orNothing = (error: unknown) => {
			if (error === DROPPED) throw error
			return undefined
		}
		// What failed of this run: a month's cover (`failed`), or only what a
		// card can do without (`lesser`). Either way the run is not a whole one:
		// it is tried again, and what it could not learn is not written down as
		// though there were nothing to learn.
		let failed = false
		let lesser = false
		const orLater = (error: unknown) => {
			if (error === DROPPED) throw error
			lesser = true
			return undefined
		}
		// (Read at the start: a favourite unmade while this run is out waits for the next)
		const released = new Set(state.released)
		// Months' covers are in: they join the card
		const settle = (changes: ReadonlyMap<MonthKey, MonthPick | undefined>) =>
			change((covers) => {
				const picks = new Map(covers.picks)
				for (const [key, pick] of changes) {
					if (pick) picks.set(key, pick)
					else picks.delete(key)
				}
				return this.#picked(state, covers, picks, false)
			})

		const favourites = (async () => {
			const filter = favouritesFilter(base, year)
			const items: Item[] = []
			let cursor: string | undefined
			for (let page = 0; page < FAVOURITES_PAGES; page++) {
				const answer = await list(filter, FAVOURITES_PAGE, cursor)
				items.push(...answer.items)
				cursor = answer.nextCursor
				if (cursor === undefined) break
			}
			// (`whole`: every favourite of the year, not only its newest)
			return {items, whole: cursor === undefined}
		})()

		const videos = list(videosFilter(base, year), VIDEOS_PAGE)
			.then((page) => {
				const {videos, byMonth: monthVideos} = videoCounts(page, months)
				change((covers) => ({...covers, videos, monthVideos}))
			})
			.catch(orLater)

		const pointsOf = pointsFilter(base, year)
		const points = pointsOf
			? read('points', () => this.#sources.points(pointsOf)).catch(orLater)
			: Promise.resolve(undefined)

		const picks = (async () => {
			const {items: listedFavourites, whole} = await favourites
			// (a favourite that cannot be shown settles nothing: its month is read as one without)
			const favouriteItems = this.#showable(listedFavourites)
			const favouriteIds = new Set(listedFavourites.map(({id}) => id))
			const favouritesByMonth = byMonth(favouriteItems)
			// The cover on the card as the newest read knows it: whether it is still a favourite
			const shownIn = (key: MonthKey) => {
				const shown = state.covers.picks.get(key)
				if (!shown) return undefined
				const isFavorite =
					whole || favouriteIds.has(shown.cover.id) ? favouriteIds.has(shown.cover.id) : shown.cover.isFavorite
				return isFavorite === shown.cover.isFavorite ? shown : {...shown, cover: {...shown.cover, isFavorite}}
			}
			// Covers that may be gone: their month has lost photos and the read made for it did not bring them
			const unsure: Array<{key: MonthKey; shown: MonthPick; fresh: MonthPick | undefined}> = []
			const decide = (key: MonthKey, listed: readonly Item[], located?: ReadonlySet<string>) => {
				const was = state.covers.picks.get(key)
				const shown = shownIn(key)
				const candidates = this.#showable(listed)
				const fresh = monthPick(candidates, located)
				// A cover that had its card for being a favourite gives it up when it
				// no longer is one (unfavourited here, or found to be by this read):
				// the month is picked as any month without a favourite is, which may
				// well be the same photo. Favouriting is how a cover is chosen, and
				// unfavouriting is how the choice is taken back, on every device.
				if (shown && fresh && !shown.cover.isFavorite && (released.has(key) || was?.cover.isFavorite)) return fresh
				if (shown && shrunk(key) && !candidates.some(({id}) => id === shown.cover.id)) {
					// (a favourite takes its place whether it is gone or not)
					if (!(fresh?.cover.isFavorite && !shown.cover.isFavorite)) {
						unsure.push({key, shown, fresh})
						return shown
					}
				}
				return stickyPick(shown, fresh)
			}

			// Favourites first: a month that has one is settled, and so is a
			// year's hero when any month has
			settle(
				new Map(
					[...favouritesByMonth].filter(([key]) => counts.has(key)).map(([key, items]) => [key, decide(key, items)]),
				),
			)

			const located = await points
			const plan = planYear(months, new Set(favouritesByMonth.keys()), located)
			let locatedIds: Set<string> | undefined
			if (located && plan.windows.length + plan.listed.length > 0) {
				locatedIds = new Set()
				for (let index = 0; index < located.count; index++) locatedIds.add(located.id(index))
			}
			const listMonth = async (key: MonthKey) => {
				const page = await list(monthFilter(base, key), MONTH_PAGE)
				settle(new Map([[key, decide(key, page.items, locatedIds)]]))
			}
			const windows = async () => {
				if (plan.windows.length === 0) return
				const page = await list(windowsFilter(base, plan.windows), WINDOWS_PAGE).catch(orNothing)
				const taken = byMonth(page?.items ?? [])
				const reached = plan.windows.filter(({key}) => (taken.get(key)?.length ?? 0) > 0)
				settle(new Map(reached.map(({key}) => [key, decide(key, taken.get(key)!, locatedIds)])))
				// A month the call did not reach (cut short, or failed) is read on its own
				await all(plan.windows.filter((window) => !reached.includes(window)).map(({key}) => listMonth(key)))
			}
			await all([windows(), ...plan.listed.map(listMonth)])

			if (unsure.length > 0) {
				// One call says which of them are still there: each photo by its own moment
				const page = await list(
					within(
						base,
						unsure.map(({shown}) => ({from: shown.cover.takenAt, to: shown.cover.takenAt + 1})),
					),
					WINDOWS_PAGE,
				).catch(orNothing)
				const there = page && new Set(page.items.map(({id}) => id))
				settle(
					new Map(
						unsure.map(({key, shown, fresh}) => [
							key,
							stickyPick(shown, fresh, there !== undefined && !there.has(shown.cover.id)),
						]),
					),
				)
			}
		})()

		// Every one of them is waited for, so one failing leaves no other
		// unheard. A read that failed leaves its month without a cover and the
		// run marked as failed, to be tried again; a dropped one ends the run:
		// it was let go, not broken.
		async function all(reads: Promise<unknown>[]) {
			const results = await Promise.allSettled(reads)
			const rejected = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
			if (rejected.includes(DROPPED)) throw DROPPED
			if (rejected.length > 0) failed = true
		}

		const places = (async () => {
			const located = await points
			const namer = located && (await this.#names().catch(orLater))
			if (!located || !namer) {
				// Nothing of this year was asked of the map: there is nothing to
				// say. The map (or the atlas) asked and not answering is another
				// matter: what was said before stands, and it is asked again.
				if (!pointsOf) change((covers) => (covers.story ? covers : {...covers, story: []}))
				return
			}
			await namer.name(located)
			const found = placesOf(located, namer.of)
			change((covers) => ({
				...covers,
				story: storyPlaces(found),
				places: new Map(months.map(({key, count}) => [key, monthPlace(found, key, count)])),
			}))
		})()

		const results = await Promise.allSettled([picks, videos, places])
		const reasons = results.flatMap((result) => (result.status === 'rejected' ? [result.reason] : []))
		const dropped = reasons.includes(DROPPED)
		failed ||= reasons.length > 0
		state.running = false
		if (userId !== this.#userId) {
			// The account changed under it: what it read belongs to nobody here
		} else if (dropped) {
			// Its cards left before it finished. What it learned stays; the rest
			// is read when a card next asks.
			state.dirty ||= wasDirty
		} else if (failed || lesser) {
			state.dirty ||= wasDirty
			state.fails++
			state.nextAt =
				this.#now() + Math.min(RETRY_MS * 2 ** (state.fails - 1), failed ? RETRY_MAX_MS : RETRY_LESSER_MAX_MS)
		} else {
			state.fails = 0
			for (const key of released) state.released.delete(key)
			// A year found changed again by the read after this one is being
			// added to: it is read less and less often while that goes on
			state.changing = before && !wasDirty && !rested ? state.changing + 1 : 0
			state.nextAt = this.#now() + Math.min(this.#refreshMs * 2 ** Math.max(0, state.changing - 1), REFRESH_MAX_MS)
			state.favorites = favorites
			this.#change(state, (covers) => ({
				// (a month that has left the library takes its cover with it)
				...this.#picked(state, covers, new Map([...covers.picks].filter(([key]) => counts.has(key))), true),
				built: {counts, favorites},
				settled: true,
			}))
			this.#save()
		}
		this.#schedule(state)
	}

	// The atlas's names, a cell at a time: made once, and again after a failure
	#names() {
		if (!this.#namer) {
			this.#namer = this.#sources.locate().then((locate) => createNamer(locate))
			this.#namer.catch(() => (this.#namer = undefined))
		}
		return this.#namer
	}

	#save() {
		clearTimeout(this.#saveTimer)
		this.#saveTimer = setTimeout(() => this.flush(), SAVE_MS)
	}

	// What is known goes to storage now (it otherwise does a moment after the last change)
	flush() {
		clearTimeout(this.#saveTimer)
		this.#saveTimer = undefined
		if (this.#userId === undefined) return
		const years = new Map<number, YearCovers>()
		for (const state of this.#years.values()) {
			// Only the library's own covers, and only of years it still has
			if (state.baseKey !== LIBRARY || (this.#calendar && !this.#calendarYear(state.year))) continue
			const {built} = state.covers
			years.set(state.year, {
				...state.covers,
				built: built && {counts: built.counts, favorites: state.favorites ?? built.favorites},
			})
		}
		writeCovers(this.#storage, this.#userId, years)
	}

	// ── What the rest of Photos says ────────────────────────────────────────

	#heard(change: CoverChange) {
		switch (change.type) {
			case 'favorite':
				return this.#favourited(change)
			case 'removed':
				return this.#removed(new Set(change.ids))
			case 'missing':
				this.#missing.add(change.id)
				return this.#removed(new Set([change.id]), true)
			case 'restored':
				return this.#touched(change.ids.length === change.items.length ? change.items : undefined)
			case 'library':
				// A year whose read failed is worth another try now
				for (const year of this.#years.values()) if (year.fails > 0) this.#schedule(year)
				return
			case 'reconnect':
				// Changes went unheard while the socket was down, and reads that
				// failed for want of it can be made now
				for (const year of this.#years.values()) {
					year.dirty = true
					if (year.fails > 0) {
						year.nextAt = 0
						clearTimeout(year.timer)
						year.timer = undefined
					}
					this.#schedule(year)
				}
				return
		}
	}

	// The years these items were taken in are to be read again; every year,
	// when the items are not all known
	#touched(items: readonly Item[] | undefined) {
		const years = items && new Set(items.map(({takenAt}) => yearOf(monthKeyOf(takenAt))))
		for (const state of this.#years.values()) {
			if (years && !years.has(state.year)) continue
			state.dirty = true
			this.#schedule(state)
		}
	}

	// Photos favourited or unfavourited here. A month whose cover is not a
	// favourite takes a new one at once: favouriting is how a cover is chosen,
	// and the card shows it the next time it is looked at, before any read.
	#favourited({ids, favorite, items}: Extract<CoverChange, {type: 'favorite'}>) {
		const changed = items.filter((item) => item.isFavorite !== favorite)
		const known = items.length === ids.length
		const delta = (favorite ? 1 : -1) * changed.length
		// (the summary is told the same, and says so in a moment)
		this.#favorites = Math.max(0, this.#favorites + delta)
		const years = new Set(items.map(({takenAt}) => yearOf(monthKeyOf(takenAt))))
		const changedIds = new Set(ids)
		const flag = <T extends {cover: MonthPick['cover']; score: number}>(pick: T): T =>
			changedIds.has(pick.cover.id) && pick.cover.isFavorite !== favorite
				? {...pick, cover: {...pick.cover, isFavorite: favorite}, score: pick.score + (favorite ? 1000 : -1000)}
				: pick
		for (const state of this.#years.values()) {
			const here = !known || years.has(state.year)
			this.#change(state, (covers) => {
				const picks = new Map<MonthKey, MonthPick>()
				let moved = false
				for (const [key, shown] of covers.picks) {
					// (A cover unfavourited: its month is picked afresh by the read that follows)
					if (!favorite && shown.cover.isFavorite && changedIds.has(shown.cover.id)) state.released.add(key)
					const pick = {...flag(shown), more: shown.more.map(flag)}
					const flagged = pick.cover !== shown.cover || pick.more.some((runner, index) => runner !== shown.more[index])
					picks.set(key, flagged ? pick : shown)
					moved ||= flagged
				}
				if (favorite && state.baseKey === LIBRARY) {
					for (const item of changed) {
						const key = monthKeyOf(item.takenAt)
						const shown = picks.get(key)
						// Only on a card that has its covers: one still being read finds the favourite itself
						if (yearOf(key) !== state.year || !covers.built || shown?.cover.isFavorite) continue
						const now = {...item, isFavorite: true}
						picks.set(key, {
							cover: coverOf(now),
							score: scoreOf(now, {sameDay: 1, position: 0.5}),
							more: shown ? [{cover: shown.cover, score: shown.score}, ...shown.more].slice(0, 2) : [],
						})
						moved = true
					}
				}
				return moved ? this.#picked(state, covers, picks) : covers
			})
			// A year that is not touched keeps counting as read: its favourites did not change
			if (!here && state.favorites !== undefined) state.favorites = Math.max(0, state.favorites + delta)
			if (here) {
				state.dirty = true
				this.#schedule(state)
			}
		}
		this.#save()
	}

	// Photos that are gone (deleted here, or found missing): any cover among
	// them gives way to its runner-up at once, so no card shows a hole or a
	// photo that is no longer there. The read that follows picks properly.
	#removed(ids: ReadonlySet<string>, reread = false) {
		for (const state of this.#years.values()) {
			let hit = false
			this.#change(state, (covers) => {
				const picks = new Map<MonthKey, MonthPick>()
				for (const [key, shown] of covers.picks) {
					const touched = ids.has(shown.cover.id) || shown.more.some(({cover}) => ids.has(cover.id))
					const pick = touched ? pickWithout(shown, ids) : shown
					hit ||= touched
					if (pick) picks.set(key, pick)
				}
				return hit ? this.#picked(state, covers, picks) : covers
			})
			// (a delete also changes the year's counts, which has it read again;
			// a photo found missing changed nothing the summary shows)
			if (hit && reread) {
				state.dirty = true
				this.#schedule(state)
			}
		}
		this.#save()
	}
}
