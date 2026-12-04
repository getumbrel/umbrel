// @vitest-environment jsdom

import {QueryClient, QueryClientProvider, type InfiniteData} from '@tanstack/react-query'
import {act, StrictMode, useSyncExternalStore, type ReactNode} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {monthKeyFor} from '@/features/photos/components/listing/time-rail/rail-scale'
import {
	ITEMS_LIST_KEY,
	useItemActions,
	useItemCache,
	type Item,
	type ItemFilter,
	type ItemsPage,
} from '@/features/photos/hooks/use-items'

import type {YearRecord} from './types'
import {forgetCoverEngine, useLibraryCalendar, useYearRecord} from './use-year-record'

// ── A library behind a fake client ─────────────────────────────────────────
//
// The hooks are the real ones. What is faked is the far side of them: the
// socket's list call, the map's points (as bytes, through fetch), the summary
// and the atlas.

type Photo = Item & {at?: [number, number]}
type Summary = {counts: {items: number; favorites: number}; months: {year: number; month: number; count: number}[]}

const mocks = vi.hoisted(() => ({
	list: vi.fn(),
	setFavorite: vi.fn(async () => undefined),
	remove: vi.fn(async () => undefined),
	summary: {value: undefined as unknown, listeners: new Set<() => void>()},
	user: {userId: 'mayank'} as {userId: string} | undefined,
	language: 'en',
}))
const setSummary = (summary: Summary | undefined) => {
	mocks.summary.value = summary
	for (const listener of [...mocks.summary.listeners]) listener()
}

vi.mock('react-i18next', async (importOriginal) => ({
	...(await importOriginal<typeof import('react-i18next')>()),
	useTranslation: () => ({i18n: {language: mocks.language}}),
}))
vi.mock('@/features/photos/components/view-context', () => ({usePhotosView: () => ({})}))
vi.mock('@/modules/auth/http-auth', () => ({authorizedHttpUrl: async (url: string) => url}))
vi.mock('@/features/photos/components/map/atlas', () => ({
	loadAtlas: async () => ({}),
	// North of 36° is home (California); south of it is Japan
	locate: (_atlas: unknown, lat: number) =>
		lat > 36
			? {iso2: 'US', country: 'United States of America', region: 'California'}
			: {iso2: 'JP', country: 'Japan', region: 'Kyoto'},
}))
vi.mock('@/trpc/trpc', () => {
	const utils = {
		client: {
			photos: {
				items: {list: {query: mocks.list}, setFavorite: {mutate: mocks.setFavorite}, delete: {mutate: mocks.remove}},
			},
		},
		user: {getHttpApiToken: {fetch: async () => 'token', invalidate: async () => undefined}},
		photos: {
			library: {
				summary: {
					invalidate: vi.fn(),
					// (One summary for each way the library is looked at: this is the whole of it)
					setData: (input: {mine?: boolean} | undefined, update: (summary: unknown) => unknown) => {
						if (input !== undefined) return
						mocks.summary.value = update(mocks.summary.value)
						for (const listener of [...mocks.summary.listeners]) listener()
					},
				},
			},
			albums: {list: {setData: vi.fn()}},
			items: {get: {invalidate: vi.fn()}},
			// (A delete asks whether Hidden still has anything in it)
			hidden: {status: {invalidate: vi.fn()}},
		},
	}
	return {
		trpcClient: {},
		trpcReact: {
			useUtils: () => utils,
			user: {get: {useQuery: () => ({data: mocks.user})}},
			photos: {
				library: {
					summary: {
						useQuery: () => ({
							data: useSyncExternalStore(
								(listener) => {
									mocks.summary.listeners.add(listener)
									return () => mocks.summary.listeners.delete(listener)
								},
								() => mocks.summary.value,
							),
						}),
					},
				},
			},
		},
	}
})
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const HOME: [number, number] = [37.77, -122.42]
const KYOTO: [number, number] = [35.01, 135.77]

let serial = 0
// Ids as the server's are (a content hash), so the map's points and the lists agree on them
const hash = () => (++serial).toString(16).padStart(64, '0')
const outing = (year: number, month: number, date: number, count: number, overrides: Partial<Photo> = {}): Photo[] =>
	Array.from({length: count}, (_, index) => ({
		id: hash(),
		kind: 'photo' as const,
		takenAt: Date.UTC(year, month - 1, date, 10) + index * 60_000,
		takenAtOffsetMinutes: 0,
		width: 4032,
		height: 3024,
		tint: 0x6a7a5a,
		isFavorite: false,
		at: HOME,
		...overrides,
	}))

// A photo as a list hands it over: without its place, which only the map knows
const listed = (photo: Photo): Item => {
	const item = {...photo}
	delete item.at
	return item
}

let photos: Photo[] = []
let pointsStatus = 200
// What was asked of the server, in order: each list call by what it was for, and each fetch of points
let asked: Array<{kind: string; year: number}> = []

const matching = (filter: ItemFilter) =>
	photos
		.filter(
			(photo) =>
				(!filter.dates || filter.dates.some(({from, to}) => photo.takenAt >= from && photo.takenAt < to)) &&
				(filter.favorite === undefined || photo.isFavorite === filter.favorite) &&
				(filter.kind === undefined || photo.kind === filter.kind),
		)
		.sort((a, b) => b.takenAt - a.takenAt || (a.id < b.id ? -1 : 1))
const yearOf = (filter: ItemFilter) => new Date(filter.dates![0]!.from).getUTCFullYear()

function serveList({filter, limit, cursor}: {filter: ItemFilter; limit: number; cursor?: string}): ItemsPage {
	const kind = filter.favorite ? 'favourites' : filter.kind === 'video' ? 'videos' : limit === 120 ? 'month' : 'windows'
	asked.push({kind, year: yearOf(filter)})
	const all = matching(filter)
	const from = cursor === undefined ? 0 : Number(cursor)
	return {
		items: all.slice(from, from + limit).map(listed),
		total: all.length,
		nextCursor: from + limit < all.length ? String(from + limit) : undefined,
	}
}

// The map's points as the server sends them (see points.ts): a count of the
// unlocated, then 52 bytes a point
function servePoints(url: string) {
	const filter = JSON.parse(new URL(url, 'http://umbrel.local').searchParams.get('filter')!) as ItemFilter
	asked.push({kind: 'points', year: yearOf(filter)})
	if (pointsStatus !== 200) return new Response('', {status: pointsStatus})
	const all = matching(filter)
	const located = all.filter((photo) => photo.at)
	const buffer = new ArrayBuffer(4 + located.length * 52)
	const view = new DataView(buffer)
	view.setUint32(0, all.length - located.length, true)
	located.forEach((photo, index) => {
		const offset = 4 + index * 52
		for (let byte = 0; byte < 32; byte++)
			view.setUint8(offset + byte, parseInt(photo.id.slice(byte * 2, byte * 2 + 2), 16))
		view.setFloat32(offset + 32, photo.at![0], true)
		view.setFloat32(offset + 36, photo.at![1], true)
		view.setFloat64(offset + 40, photo.takenAt, true)
	})
	return new Response(buffer, {status: 200})
}

const summaryOf = (): Summary => {
	const months = new Map<number, number>()
	for (const photo of photos) {
		const date = new Date(photo.takenAt)
		const key = monthKeyFor(date.getUTCFullYear(), date.getUTCMonth() + 1)
		months.set(key, (months.get(key) ?? 0) + 1)
	}
	return {
		counts: {items: photos.length, favorites: photos.filter((photo) => photo.isFavorite).length},
		months: [...months]
			.sort(([a], [b]) => b - a)
			.map(([key, count]) => ({year: Math.floor(key / 12), month: (key % 12) + 1, count})),
	}
}

// 2024: Japan in April, a small June, a day out in October, Christmas. 2023: two months at home.
const library = () => [
	...outing(2024, 4, 3, 90, {at: KYOTO}),
	...outing(2024, 6, 9, 12),
	...outing(2024, 10, 5, 70),
	...outing(2024, 12, 25, 30),
	...outing(2023, 12, 24, 20),
	...outing(2023, 3, 2, 9),
]
const april = monthKeyFor(2024, 4)
const june = monthKeyFor(2024, 6)

// ── Cards ─────────────────────────────────────────────────────────────────

let client!: QueryClient
let root!: Root
let container!: HTMLDivElement
const records = new Map<string, YearRecord>()
let renders = 0

function Card({year, name = String(year), enabled}: {year: number; name?: string; enabled?: boolean}) {
	const record = useYearRecord(year, {enabled})
	records.set(name, record)
	renders++
	return null
}
let actions!: ReturnType<typeof useItemActions>
let cache!: ReturnType<typeof useItemCache>
let calendar: ReturnType<typeof useLibraryCalendar>
function Hands() {
	actions = useItemActions()
	cache = useItemCache()
	calendar = useLibraryCalendar()
	return null
}

const mount = (cards: ReactNode, {strict = false} = {}) => {
	const tree = (
		<QueryClientProvider client={client}>
			<MemoryRouter initialEntries={['/photos']}>
				<Hands />
				{cards}
			</MemoryRouter>
		</QueryClientProvider>
	)
	act(() => root.render(strict ? <StrictMode>{tree}</StrictMode> : tree))
}
// Everything in flight lands and is drawn, without the clock moving
const landed = async () => {
	for (let turn = 0; turn < 12; turn++) await act(() => vi.advanceTimersByTimeAsync(0))
}
const record = (name: string | number) => records.get(String(name))!
const kinds = (year?: number) =>
	asked
		.splice(0)
		.flatMap((call) => (year === undefined || call.year === year ? [call.kind] : []))
		.sort()

beforeEach(() => {
	vi.useFakeTimers()
	vi.setSystemTime(new Date('2026-12-02T12:00:00Z'))
	serial = 0
	photos = library()
	pointsStatus = 200
	asked = []
	records.clear()
	renders = 0
	mocks.user = {userId: 'mayank'}
	mocks.language = 'en'
	mocks.list.mockImplementation(async (input) => serveList(input))
	vi.stubGlobal(
		'fetch',
		vi.fn(async (url: string) => servePoints(url)),
	)
	localStorage.clear()
	setSummary(summaryOf())
	client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
	container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
})

afterEach(() => {
	act(() => root.unmount())
	container.remove()
	forgetCoverEngine(client)
	client.clear()
	vi.unstubAllGlobals()
	vi.clearAllMocks()
	vi.useRealTimers()
})

describe('useLibraryCalendar', () => {
	it('is every year and month that holds items, from the summary alone', () => {
		mount(null)
		expect(calendar!.years.map(({year, count, months}) => [year, count, months.length])).toEqual([
			[2024, 202, 4],
			[2023, 29, 2],
		])
		expect(asked).toEqual([])
	})

	it('is undefined until the summary is in', () => {
		setSummary(undefined)
		mount(null)
		expect(calendar).toBeUndefined()
	})
})

describe('useYearRecord', () => {
	it('is the calendar’s year at once, and its covers, places and counts when its reads are back', async () => {
		mount(<Card year={2024} />)
		expect(record(2024)).toEqual({
			year: 2024,
			count: 202,
			months: [
				{key: monthKeyFor(2024, 12), count: 30},
				{key: monthKeyFor(2024, 10), count: 70},
				{key: june, count: 12},
				{key: april, count: 90},
			],
			covers: [],
			settled: false,
		})
		await landed()
		const year = record(2024)
		expect(year.settled).toBe(true)
		expect(year.covers).toHaveLength(3)
		expect(year.covers[0]).toBe(april)
		expect(year.months.every((month) => month.cover)).toBe(true)
		expect(year.story).toBe('Japan')
		expect(year.months.map((month) => month.place)).toEqual([null, null, null, 'Japan'])
		expect(year.videos).toBe(0)
		expect(year.months.map((month) => month.videos)).toEqual([0, 0, 0, 0])
	})

	it('asks four things for a year a phone took with no favourites in it: three list calls and the map', async () => {
		mount(<Card year={2024} />)
		await landed()
		expect(kinds()).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(mocks.list).toHaveBeenCalledTimes(3)
		expect(fetch).toHaveBeenCalledTimes(1)
	})

	it('asks three when every month has a favourite', async () => {
		for (const [month, date] of [
			[4, 3],
			[6, 9],
			[10, 5],
			[12, 25],
		] as const)
			photos.find(
				(photo) =>
					photo.takenAt >= Date.UTC(2024, month - 1, date) && photo.takenAt < Date.UTC(2024, month - 1, date + 1),
			)!.isFavorite = true
		setSummary(summaryOf())
		mount(<Card year={2024} />)
		await landed()
		expect(kinds()).toEqual(['favourites', 'points', 'videos'])
		expect(
			record(2024).covers.map((key) => record(2024).months.find((month) => month.key === key)!.cover!.isFavorite),
		).toEqual([true, true, true])
	})

	it('asks one more for each large month of a year the map knows nothing of', async () => {
		photos = photos.map((photo) => ({...photo, at: undefined}))
		mount(<Card year={2024} />)
		await landed()
		// April (90) and October (70) are read on their own; June and December with the others
		expect(kinds()).toEqual(['favourites', 'month', 'month', 'points', 'videos', 'windows'])
		expect(record(2024).settled).toBe(true)
		expect(record(2024).story).toBeNull()
	})

	it('still has its covers when the map’s points fail, and no story', async () => {
		pointsStatus = 500
		mount(<Card year={2024} />)
		await landed()
		expect(kinds()).toEqual(['favourites', 'month', 'month', 'points', 'videos', 'windows'])
		const year = record(2024)
		expect(year.months.every((month) => month.cover)).toBe(true)
		expect(year.covers).toHaveLength(3)
		// Where it went is not known (which is not nowhere), and the map is asked again
		expect(year.story).toBeUndefined()
		expect(year.settled).toBe(false)
	})

	it('reads a year once for all of its cards, and once under React’s double mount', async () => {
		mount(
			<>
				<Card year={2024} name='year card' />
				<Card year={2024} name='april' />
				<Card year={2024} name='june' />
			</>,
			{strict: true},
		)
		await landed()
		expect(kinds()).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(record('april')).toEqual(record('year card'))
	})

	it('only reads what is known when it is not enabled', async () => {
		mount(<Card year={2024} enabled={false} />)
		await landed()
		expect(asked).toEqual([])
		expect(record(2024).settled).toBe(false)
		// … and shows what another card had read
		mount(
			<>
				<Card year={2024} enabled={false} name='reader' />
				<Card year={2024} name='asker' />
			</>,
		)
		await landed()
		expect(record('reader').covers).toHaveLength(3)
	})

	it('reads nothing for a year the library does not have', async () => {
		mount(<Card year={2016} />)
		await landed()
		expect(asked).toEqual([])
		expect(record(2016)).toEqual({year: 2016, count: 0, months: [], covers: [], settled: false})
	})

	it('does not read a year again when another year’s counts change', async () => {
		mount(
			<>
				<Card year={2024} />
				<Card year={2023} />
			</>,
		)
		await landed()
		asked = []
		await act(() => vi.advanceTimersByTimeAsync(10_000))
		const before = record(2024)

		photos.push(...outing(2023, 8, 8, 10))
		act(() => setSummary(summaryOf()))
		await landed()
		expect(asked.every((call) => call.year === 2023)).toBe(true)
		expect(kinds(2023)).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(record(2023).count).toBe(39)
		expect(record(2023).months).toHaveLength(3)
		// 2024's card was given nothing new to draw
		expect(record(2024)).toBe(before)
	})

	it('follows the calendar’s counts at once, and keeps its picture', async () => {
		mount(<Card year={2024} />)
		await landed()
		const cover = record(2024).months[2]!.cover
		photos.push(...outing(2024, 6, 20, 40))
		act(() => setSummary(summaryOf()))
		expect(record(2024).count).toBe(242)
		expect(record(2024).months[2]).toMatchObject({key: june, count: 52, cover})
		await act(() => vi.advanceTimersByTimeAsync(10_000))
		await landed()
		expect(record(2024).months[2]!.cover).toEqual(cover)
	})

	it('names places in the language of the UI', async () => {
		mocks.language = 'fr'
		mount(<Card year={2024} />)
		await landed()
		expect(record(2024).story).toBe('Japon')
		expect(record(2024).months[3]!.place).toBe('Japon')
	})

	it('draws from what was kept on the last visit, in its first frame, and asks for nothing', async () => {
		mount(<Card year={2024} />)
		await landed()
		await act(() => vi.advanceTimersByTimeAsync(500))
		const known = record(2024)
		expect(Object.keys(localStorage)).toEqual(['photos:covers:v2:mayank'])
		asked = []

		// A new visit: another page load, another query client
		act(() => root.unmount())
		forgetCoverEngine(client)
		client = new QueryClient()
		root = createRoot(container)
		records.clear()
		renders = 0
		mount(<Card year={2024} />)
		expect(renders).toBe(1)
		expect(record(2024)).toEqual(known)
		await act(() => vi.advanceTimersByTimeAsync(60_000))
		expect(asked).toEqual([])
	})

	it('reads no year until it knows whose library it is, and keeps accounts apart', async () => {
		mocks.user = undefined
		mount(<Card year={2024} />)
		await landed()
		expect(asked).toEqual([])
		mocks.user = {userId: 'luna'}
		mount(<Card year={2024} />)
		await landed()
		expect(kinds()).toHaveLength(4)
		await act(() => vi.advanceTimersByTimeAsync(500))
		expect(Object.keys(localStorage)).toEqual(['photos:covers:v2:luna'])
	})
})

describe('changes made in Photos', () => {
	// The grid's own list, as the item actions find items in it
	const listKey = [...ITEMS_LIST_KEY, {input: {filter: {}, limit: 200}, type: 'infinite'}]
	const showList = () =>
		client.setQueryData(listKey, {
			pages: [{items: photos.map(listed), total: photos.length}],
			pageParams: [null],
		})

	it('a favourite reaches its month’s card and the year’s hero at once, then the year is read again', async () => {
		mount(<Card year={2024} />)
		await landed()
		await act(() => vi.advanceTimersByTimeAsync(10_000))
		showList()
		asked = []
		const item = photos.find((photo) => photo.takenAt >= Date.UTC(2024, 5, 1) && photo.takenAt < Date.UTC(2024, 6, 1))!
		expect(record(2024).covers[0]).toBe(april)

		mocks.setFavorite.mockImplementation(async () => {
			item.isFavorite = true
		})
		let favouriting!: Promise<unknown>
		act(() => {
			favouriting = actions.setFavorite({ids: [item.id], favorite: true})
		})
		// Before the server has answered, and before anything is read
		expect(record(2024).months[2]!.cover).toMatchObject({id: item.id, isFavorite: true})
		expect(record(2024).covers[0]).toBe(june)
		await act(async () => void (await favouriting))
		await landed()
		expect(kinds(2024)).toEqual(['favourites', 'points', 'videos', 'windows'])
		expect(record(2024).months[2]!.cover).toMatchObject({id: item.id, isFavorite: true})
		expect(record(2024).covers[0]).toBe(june)
	})

	it('a delete takes the cover off its card at once, for the next best photo', async () => {
		mount(<Card year={2024} />)
		await landed()
		await act(() => vi.advanceTimersByTimeAsync(10_000))
		showList()
		asked = []
		const shown = record(2024).months[2]!.cover!

		mocks.remove.mockImplementation(async () => {
			photos = photos.filter((photo) => photo.id !== shown.id)
		})
		let deleting!: Promise<unknown>
		act(() => {
			deleting = actions.deleteItems({ids: [shown.id]})
		})
		// The card has moved on, and counts what the delete will come to
		const next = record(2024).months[2]!
		expect(next.cover).toBeDefined()
		expect(next.cover!.id).not.toBe(shown.id)
		expect(next.count).toBe(11)
		// Nothing is read while the delete is being carried out
		expect(asked).toEqual([])
		await act(async () => void (await deleting))
		await landed()
		expect(kinds(2024)).toContain('favourites')
		expect(record(2024).months[2]!.cover!.id).not.toBe(shown.id)
		expect(record(2024).months[2]!.cover!.id).toBe(next.cover!.id)
	})

	it('the lists’ own edits leave the records alone: they are not under the lists’ key', async () => {
		mount(<Card year={2024} />)
		await landed()
		// Nothing of the covers' is among the item lists, where every query is taken for pages
		expect(client.getQueryCache().findAll({queryKey: ITEMS_LIST_KEY})).toEqual([])
		showList()
		const before = record(2024)
		const cover = before.months[0]!.cover!

		expect(() => act(() => cache.patch([cover.id], (item) => ({...item, isFavorite: true})))).not.toThrow()
		expect(() => act(() => cache.remove([cover.id]))).not.toThrow()
		// The list took both edits …
		const list = client.getQueryData<InfiniteData<ItemsPage>>(listKey)!.pages[0]!.items
		expect(list).toHaveLength(photos.length - 1)
		expect(list.some((item) => item.id === cover.id)).toBe(false)
		// … and the card is as it was: only a change that is really made reaches it
		expect(record(2024)).toBe(before)
		expect(client.getQueryCache().findAll({queryKey: ITEMS_LIST_KEY})).toHaveLength(1)
	})
})
