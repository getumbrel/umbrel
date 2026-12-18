// @vitest-environment jsdom

import {QueryClient, QueryClientProvider, useQuery} from '@tanstack/react-query'
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {MemoryRouter} from 'react-router-dom'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {SEARCH_QUERY_KEY} from '@/features/photos/constants'

import {PhotosViewProvider, usePhotosView, type PhotosSearch} from './view-context'

vi.mock('@/hooks/use-is-mobile', () => ({useIsMobile: () => false}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

describe('the Photos search field', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>
	let client: QueryClient
	let search!: PhotosSearch
	// Every search asked, in order, each answered by hand
	const answers = new Map<string, (answer: unknown) => void>()

	// Asks Search for the applied text, as the listing does
	function Probe() {
		search = usePhotosView().search
		const input = {query: search.appliedText, scope: 'photos'}
		useQuery({
			queryKey: [...SEARCH_QUERY_KEY, {input, type: 'infinite'}],
			queryFn: () => new Promise((resolve) => answers.set(input.query, resolve)),
			enabled: input.query !== '',
		})
		return null
	}

	const wait = (ms: number) => act(async () => new Promise<void>((resolve) => setTimeout(resolve, ms)))
	// Typed, and the keys left alone for longer than the beat
	const type = async (text: string) => {
		act(() => search.setText(text))
		await wait(300)
	}
	const land = async (text: string) => {
		answers.get(text)!([])
		await wait(30)
	}
	const asked = () => [...answers.keys()]

	beforeEach(() => {
		answers.clear()
		client = new QueryClient({defaultOptions: {queries: {retry: false}}})
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
		act(() =>
			root.render(
				<MemoryRouter>
					<QueryClientProvider client={client}>
						<PhotosViewProvider>
							<Probe />
						</PhotosViewProvider>
					</QueryClientProvider>
				</MemoryRouter>,
			),
		)
	})

	afterEach(() => {
		act(() => root.unmount())
		container.remove()
		client.clear()
	})

	test('asks a refinement once the answer before it is in, and nothing typed on the way', async () => {
		await type('luke')
		await type('luke tom')
		await type('luke tom em hiking')
		expect(asked()).toEqual(['luke'])

		// At once: the keys have been still for longer than the beat already
		await land('luke')
		expect(asked()).toEqual(['luke', 'luke tom em hiking'])
	})

	test('still waits for the keys to pause when the answer lands while typing', async () => {
		await type('luke')
		act(() => search.setText('luke t'))
		await land('luke')
		expect(asked()).toEqual(['luke'])
		await wait(300)
		expect(asked()).toEqual(['luke', 'luke t'])
	})

	test('asks a different question at once, and a refinement whose wait has been long enough', async () => {
		await type('car')
		await type('hiking')
		expect(asked()).toEqual(['car', 'hiking'])

		await type('hiking luke')
		expect(asked()).toEqual(['car', 'hiking'])
		await wait(1000)
		expect(asked()).toEqual(['car', 'hiking', 'hiking luke'])
	})

	test('empties at once while a search is on its way', async () => {
		await type('car')
		act(() => search.setText(''))
		expect(search.appliedText).toBe('')
	})
})
