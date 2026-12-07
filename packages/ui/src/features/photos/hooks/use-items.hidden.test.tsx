// @vitest-environment jsdom

import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {useItems, type ItemFilter} from '@/features/photos/hooks/use-items'

const fixtures = vi.hoisted(() => ({
	listOptions: undefined as {enabled?: boolean} | undefined,
	// What the list's query holds, asked for or not
	listData: undefined as {pages: Array<{items: Array<{id: string}>; total: number}>} | undefined,
	hiddenUnlocked: false,
}))

vi.mock('@/features/photos/components/view-context', () => ({
	usePhotosView: () => ({pageSize: 200}),
}))

vi.mock('@/features/photos/components/hidden-context', () => ({
	usePhotosHidden: () => ({unlocked: fixtures.hiddenUnlocked}),
}))

vi.mock('@/trpc/trpc', () => ({
	trpcReact: {
		photos: {
			items: {
				list: {
					// (Asked for twice, the list and its tail: the list is first)
					useInfiniteQuery: (_input: unknown, options: {enabled?: boolean}) => {
						fixtures.listOptions ??= options
						return {data: fixtures.listData, hasNextPage: false, isFetchingNextPage: false, isLoading: false}
					},
				},
			},
		},
	},
}))
// The list's cache key, as tRPC shapes it (the procedure above is a stand-in it couldn't read a path from)
vi.mock('@trpc/react-query', () => ({
	getQueryKey: (_procedure: unknown, input: unknown, type: string) => [['photos', 'items', 'list'], {input, type}],
}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

describe('useItems and Hidden', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>

	beforeEach(() => {
		container = document.createElement('div')
		document.body.appendChild(container)
	})

	afterEach(() => {
		container.remove()
		fixtures.listData = undefined
	})

	let list: ReturnType<typeof useItems> | undefined
	const enabledFor = (filter: ItemFilter, unlocked: boolean) => {
		fixtures.listOptions = undefined
		fixtures.hiddenUnlocked = unlocked
		function Probe() {
			list = useItems(filter)
			return null
		}
		root = createRoot(container)
		act(() =>
			root.render(
				<QueryClientProvider client={new QueryClient()}>
					<MemoryRouter>
						<Probe />
					</MemoryRouter>
				</QueryClientProvider>,
			),
		)
		act(() => root.unmount())
		// (Set by the mocked query while rendering, which TypeScript can't see)
		return (fixtures.listOptions as {enabled?: boolean} | undefined)?.enabled
	}

	test('asks for Hidden only once it is unlocked', () => {
		expect(enabledFor({hidden: true}, false)).toBe(false)
		expect(enabledFor({hidden: true}, true)).toBe(true)
		// Every other list is asked for either way
		expect(enabledFor({favorite: true}, false)).toBe(true)
	})

	test('shows nothing of Hidden once it is locked again', () => {
		// A query that is no longer asked for still holds what it last read
		fixtures.listData = {pages: [{items: [{id: 'a'}, {id: 'b'}], total: 2}]}
		enabledFor({hidden: true}, true)
		expect(list).toMatchObject({items: [{id: 'a'}, {id: 'b'}], total: 2})
		enabledFor({hidden: true}, false)
		expect(list).toMatchObject({items: [], total: undefined})
		// Any other list is shown either way
		enabledFor({favorite: true}, false)
		expect(list).toMatchObject({items: [{id: 'a'}, {id: 'b'}], total: 2})
	})
})
