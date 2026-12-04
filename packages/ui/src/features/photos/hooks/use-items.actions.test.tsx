// @vitest-environment jsdom

import {QueryClient, QueryClientProvider, QueryObserver, type InfiniteData} from '@tanstack/react-query'
import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {MemoryRouter, Route, Routes} from 'react-router-dom'
import {afterEach, beforeEach, expect, it, vi} from 'vitest'

import {moveActivity} from './move-activity'
import {useItemActions, type ItemsPage} from './use-items'

type Summary = {counts: {items: number; favorites: number; photos: number; videos: number; deleted: number}}

const mocks = vi.hoisted(() => ({
	remove: vi.fn<(input: {ids: string[]}) => Promise<number>>(),
	list: vi.fn(),
	summary: undefined as unknown,
	invalidateSummary: vi.fn(),
	setHidden: vi.fn<(input: {ids: string[]; hidden: boolean}) => Promise<boolean>>(),
	hiddenStatus: undefined as unknown,
}))

vi.mock('@/features/photos/components/view-context', () => ({usePhotosView: () => ({})}))
vi.mock('@/modules/auth/http-auth', () => ({authorizedHttpUrl: async (url: string) => url}))
vi.mock('@/trpc/trpc', () => ({
	trpcClient: {photos: {items: {list: {query: mocks.list}}}},
	trpcReact: {
		useUtils: () => ({
			client: {photos: {items: {delete: {mutate: mocks.remove}, setHidden: {mutate: mocks.setHidden}}}},
			photos: {
				library: {
					summary: {
						invalidate: mocks.invalidateSummary,
						// (One summary for each way the library is looked at: this is the whole of it)
						setData: (input: {mine?: boolean} | undefined, update: (summary: unknown) => unknown) => {
							if (input === undefined) mocks.summary = update(mocks.summary)
						},
					},
				},
				albums: {list: {setData: vi.fn()}, invalidate: vi.fn()},
				items: {get: {invalidate: vi.fn()}},
				hidden: {
					status: {
						invalidate: vi.fn(),
						setData: (_input: undefined, status: unknown) => {
							mocks.hiddenStatus = status
						},
					},
				},
			},
		}),
	},
}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const key = [['photos', 'items', 'list'], {input: {filter: {}, limit: 200}, type: 'infinite'}]
const library = Array.from({length: 6000}, (_, index) => `item-${index}`)
const page = (ids: string[]): ItemsPage => ({
	items: ids.map((id) => ({id, kind: 'photo', takenAt: Date.UTC(2024, 5, 1), width: 4, height: 3, isFavorite: false})),
	total: ids.length,
	nextCursor: undefined,
})

let actions!: ReturnType<typeof useItemActions>
function Probe() {
	actions = useItemActions()
	return null
}

let client!: QueryClient
let root!: Root
let container!: HTMLDivElement
const listed = () => client.getQueryData<InfiniteData<ItemsPage>>(key)!.pages.flatMap((entry) => entry.items).length

beforeEach(() => {
	client = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
	client.setQueryData(key, {pages: [page(library)], pageParams: [null]})
	mocks.summary = {
		counts: {items: 6000, favorites: 0, photos: 6000, videos: 0, deleted: 0},
		bySubKind: {live: 0, panorama: 0, screenshot: 0, spherical: 0},
		months: [{year: 2024, month: 6, count: 6000}],
	}
	mocks.hiddenStatus = undefined
	container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
	render('/photos')
})

function render(path: string) {
	act(() =>
		root.render(
			<QueryClientProvider client={client}>
				<MemoryRouter key={path} initialEntries={[path]}>
					<Routes>
						<Route path='/photos' element={<Probe />} />
						<Route path='/photos/:section' element={<Probe />} />
					</Routes>
				</MemoryRouter>
			</QueryClientProvider>,
		),
	)
}

afterEach(() => {
	act(() => root.unmount())
	container.remove()
	client.clear()
	vi.clearAllMocks()
})

it('deletes a selection of any size as one change on screen and a batch at a time on the server', async () => {
	const answers: (() => void)[] = []
	mocks.remove.mockImplementation(({ids}) => new Promise((resolve) => answers.push(() => resolve(ids.length))))
	let finished = false
	let deleting!: Promise<unknown>
	await act(async () => {
		deleting = actions.deleteItems({ids: library}).then(() => (finished = true))
	})
	// On screen at once: every tile gone, the count what it will come to
	expect(listed()).toBe(0)
	expect((mocks.summary as Summary).counts).toMatchObject({items: 0, deleted: 6000})
	expect(moveActivity.isRunning()).toBe(true)
	// To the server in batches no request refuses, one after another
	expect(mocks.remove.mock.calls.map(([input]) => input.ids.length)).toEqual([2500])
	await act(async () => answers[0]!())
	expect(mocks.remove.mock.calls.map(([input]) => input.ids.length)).toEqual([2500, 2500])
	await act(async () => answers[1]!())
	expect(mocks.remove.mock.calls.map(([input]) => input.ids.length)).toEqual([2500, 2500, 1000])
	expect(finished).toBe(false)
	await act(async () => {
		answers[2]!()
		await deleting
	})
	expect(mocks.remove.mock.calls.flatMap(([input]) => input.ids)).toEqual(library)
	expect(moveActivity.isRunning()).toBe(false)
	expect(mocks.invalidateSummary).toHaveBeenCalled()
})

it('carries on past what the server cannot delete, shows it again and hands it back', async () => {
	// One photo in a read-only folder: the request that names it is refused from that photo on
	const stuck = 'item-3141'
	const deleted = new Set<string>()
	mocks.remove.mockImplementation(async ({ids}) => {
		for (const id of ids) {
			if (id === stuck) throw new Error('[cloud-read-only]')
			deleted.add(id)
		}
		return ids.length
	})
	mocks.list.mockImplementation(async () => page(library.filter((id) => !deleted.has(id))))
	const stop = new QueryObserver(client, {
		queryKey: key,
		queryFn: () => client.getQueryData(key),
		staleTime: Infinity,
	}).subscribe(() => {})
	try {
		let result!: {failed: string[]; kept: number}
		await act(async () => {
			result = await actions.deleteItems({ids: library})
		})
		expect(result).toEqual({failed: [stuck], kept: 0})
		expect(deleted.size).toBe(5999)
		await vi.waitFor(() => expect(listed()).toBe(1))
		expect(moveActivity.isRunning()).toBe(false)
	} finally {
		stop()
	}
})

it('fails as a whole, and reads the list back, when the server takes none of it', async () => {
	mocks.remove.mockRejectedValue(new Error('too many SQL variables'))
	mocks.list.mockResolvedValue(page(library))
	// Only a list something is showing is read again
	const stop = new QueryObserver(client, {
		queryKey: key,
		queryFn: () => client.getQueryData(key),
		staleTime: Infinity,
	}).subscribe(() => {})
	try {
		let failure: unknown
		await act(async () => {
			await actions.deleteItems({ids: library}).catch((error) => (failure = error))
		})
		expect(String(failure)).toContain('too many SQL variables')
		await vi.waitFor(() => expect(listed()).toBe(6000))
		// From the top: the first page's param is not a cursor
		expect(mocks.list).toHaveBeenCalledWith({filter: {}, cursor: undefined, limit: 1000})
		expect(moveActivity.isRunning()).toBe(false)
	} finally {
		stop()
	}
})

const hiddenKey = [['photos', 'items', 'list'], {input: {filter: {hidden: true}, limit: 200}, type: 'infinite'}]
const listedIn = (queryKey: unknown[]) => client.getQueryData<InfiniteData<ItemsPage>>(queryKey)!.pages[0]!

it('hides items out of every list and the library’s counts, and says Hidden holds something', async () => {
	mocks.setHidden.mockResolvedValue(true)
	const hiding = library.slice(0, 10)
	await act(async () => {
		await actions.setHidden({ids: hiding, hidden: true})
	})
	expect(mocks.setHidden).toHaveBeenCalledWith({ids: hiding, hidden: true})
	expect(listedIn(key).items).toHaveLength(5990)
	expect(listedIn(key).total).toBe(5990)
	expect((mocks.summary as Summary).counts).toMatchObject({items: 5990, photos: 5990, deleted: 0})
	expect(mocks.hiddenStatus).toEqual({hasItems: true})
})

it('unhides items out of Hidden’s list alone, and back into the counts', async () => {
	mocks.setHidden.mockResolvedValue(true)
	const hidden = ['hidden-0', 'hidden-1', 'hidden-2']
	client.setQueryData(hiddenKey, {pages: [page(hidden)], pageParams: [null]})
	render('/photos/hidden')
	await act(async () => {
		await actions.setHidden({ids: hidden.slice(0, 2), hidden: false})
	})
	expect(listedIn(hiddenKey).items.map((item) => item.id)).toEqual(['hidden-2'])
	expect(listedIn(hiddenKey).total).toBe(1)
	expect(listedIn(key).items).toHaveLength(6000)
	expect((mocks.summary as Summary).counts).toMatchObject({items: 6002, photos: 6002})
})

it('counts what is deleted from Hidden into the Trash without taking it from the library', async () => {
	mocks.remove.mockResolvedValue(1)
	client.setQueryData(hiddenKey, {pages: [page(['hidden-0'])], pageParams: [null]})
	render('/photos/hidden')
	await act(async () => {
		await actions.deleteItems({ids: ['hidden-0']})
	})
	expect(listedIn(hiddenKey).items).toHaveLength(0)
	expect((mocks.summary as Summary).counts).toMatchObject({items: 6000, photos: 6000, deleted: 1})
})

it('takes a deleted item out of a search that found it, whichever shape its answer is cached in', async () => {
	mocks.remove.mockImplementation(async ({ids}) => ids.length)
	const found = (...ids: string[]) => ({
		understood: {chips: [], text: 'beach'},
		results: ids.map((id) => ({photo: page([id]).items[0]})),
		total: 3,
	})
	// A ranked search in Photos is pages of answers; the command palette's is one
	const ranked = [['search', 'query'], {input: {query: 'beach', scope: 'photos', filter: {}}, type: 'infinite'}]
	const whole = [['search', 'query'], {input: {query: 'beach', scope: 'all'}, type: 'query'}]
	client.setQueryData(ranked, {pages: [found('item-1', 'item-2'), found('item-3')], pageParams: [0, 2]})
	client.setQueryData(whole, found('item-1', 'item-2', 'item-3'))
	await act(async () => {
		await actions.deleteItems({ids: ['item-2']})
	})
	type Answer = ReturnType<typeof found>
	const idsOf = (answer: Answer) => answer.results.map((result) => result.photo!.id)
	const pages = client.getQueryData<InfiniteData<Answer>>(ranked)!.pages
	expect(pages.map(idsOf)).toEqual([['item-1'], ['item-3']])
	// … and off the count of what it found, on every page
	expect(pages.map((answer) => answer.total)).toEqual([2, 2])
	expect(idsOf(client.getQueryData<Answer>(whole)!)).toEqual(['item-1', 'item-3'])
	expect(listed()).toBe(5999)
})

it("deletes only what is the account's own, and leaves what others share where it is", async () => {
	mocks.remove.mockImplementation(async ({ids}) => ids.length)
	// Two of the library are someone else's photos, shared with this account
	const shared = ['item-10', 'item-20']
	client.setQueryData<InfiniteData<ItemsPage>>(key, (data) => ({
		...data!,
		pages: data!.pages.map((entry) => ({
			...entry,
			items: entry.items.map((item) => (shared.includes(item.id) ? {...item, sharedBy: 'sarah'} : item)),
		})),
	}))
	let result!: {failed: string[]; kept: number}
	await act(async () => {
		result = await actions.deleteItems({ids: ['item-9', 'item-10', 'item-11', 'item-20']})
	})
	// The server is only asked for the account's own, and how many were kept is handed back
	expect(mocks.remove.mock.calls.map(([input]) => input.ids)).toEqual([['item-9', 'item-11']])
	expect(result).toEqual({failed: [], kept: 2})
	expect(listed()).toBe(5998)
	expect((mocks.summary as Summary).counts).toMatchObject({items: 5998, deleted: 2})

	// Nothing of one's own among them: nothing is asked of the server at all
	mocks.remove.mockClear()
	await act(async () => {
		result = await actions.deleteItems({ids: shared})
	})
	expect(mocks.remove).not.toHaveBeenCalled()
	expect(result).toEqual({failed: [], kept: 2})
	expect(listed()).toBe(5998)
	expect(moveActivity.isRunning()).toBe(false)
})
