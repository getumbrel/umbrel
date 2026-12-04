// @vitest-environment jsdom

import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {expect, test, vi} from 'vitest'

import {PhotosHiddenProvider, usePhotosHidden} from '@/features/photos/components/hidden-context'

const server = vi.hoisted(() => ({
	unlock: vi.fn(async () => true),
	lock: vi.fn(async () => true),
}))

vi.mock('@/trpc/trpc', () => ({
	trpcReact: {
		useUtils: () => ({client: {photos: {hidden: {unlock: {mutate: server.unlock}, lock: {mutate: server.lock}}}}}),
		photos: {hidden: {status: {useQuery: () => ({data: {hasItems: true}})}}},
	},
}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

// As tRPC keys them: the procedure's path, then its input
const list = (filter: object) => [['photos', 'items', 'list'], {input: {filter}, type: 'infinite'}]
const search = (filter?: object) => [
	['search', 'query'],
	{input: {query: 'beach', scope: 'photos', ...(filter ? {filter} : {})}, type: 'infinite'},
]

// Who is in Hidden, and how much of someone was counted in it
const people = [['photos', 'hidden', 'people'], {type: 'query'}]
const counted = [['photos', 'people', 'countPhotos'], {input: {ids: ['anna'], hidden: false}, type: 'query'}]

test('locking Hidden leaves nothing of it in the browser: its lists, its people or the searches made in it', async () => {
	const queryClient = new QueryClient()
	const cached = [
		list({hidden: true}),
		list({favorite: true}),
		search({hidden: true}),
		search({favorite: true}),
		search(),
		people,
		counted,
	]
	const fill = () => {
		for (const key of cached) queryClient.setQueryData(key, {pages: []})
	}
	const kept = () => cached.filter((key) => queryClient.getQueryData(key) !== undefined)
	let hidden: ReturnType<typeof usePhotosHidden> | undefined
	function Probe() {
		hidden = usePhotosHidden()
		return null
	}
	const container = document.createElement('div')
	const root = createRoot(container)
	act(() =>
		root.render(
			<QueryClientProvider client={queryClient}>
				<PhotosHiddenProvider>
					<Probe />
				</PhotosHiddenProvider>
			</QueryClientProvider>,
		),
	)
	await act(() => hidden!.unlock('umbrel'))
	fill()
	act(() => hidden!.lock())
	expect(server.lock).toHaveBeenCalled()
	expect(kept()).toEqual([list({favorite: true}), search({favorite: true}), search()])

	// … nor when Photos closes with it open
	await act(() => hidden!.unlock('umbrel'))
	fill()
	act(() => root.unmount())
	expect(kept()).toEqual([list({favorite: true}), search({favorite: true}), search()])
})
