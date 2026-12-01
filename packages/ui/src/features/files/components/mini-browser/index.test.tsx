// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import type {FileSystemItem} from '@/features/files/types'

import {MiniBrowser} from './index'

const folder = (path: string): FileSystemItem => ({
	path,
	name: path.split('/').pop()!,
	type: 'directory',
	size: 0,
	modified: 0,
	operations: [],
})
const folders: Record<string, FileSystemItem[]> = {
	'/Home': [folder('/Home/Documents'), folder('/Home/Downloads')],
	'/Home/Downloads': [folder('/Home/Downloads/Installers')],
}

vi.mock('@/features/files/hooks/use-list-directory', () => ({
	useListDirectory: (path: string) => ({
		listing: {items: folders[path] ?? [], hasMore: false},
		isLoading: false,
		fetchMoreItems: async () => {},
	}),
}))
vi.mock('@/trpc/trpc', () => ({
	trpcReact: {
		useUtils: () => ({files: {list: {invalidate: () => {}}}}),
		files: {createDirectory: {useMutation: () => ({mutate: () => {}})}},
	},
}))
vi.mock('@tanstack/react-query', () => ({useQuery: () => ({data: undefined, isLoading: false})}))
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
vi.mock('@/utils/i18n', () => ({t: (key: string) => key}))
vi.mock('@/hooks/use-is-mobile', () => ({useIsMobile: () => false, useIsSmallMobile: () => false}))
vi.mock('@/features/files/components/shared/file-item-icon', () => ({FileItemIcon: () => null}))
vi.mock('@/components/ui/toast', () => ({toast: {error: () => {}}}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

describe('mini browser: entries that can’t be picked', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>
	let onSelect = vi.fn<(path: string) => void>()
	beforeEach(async () => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
		onSelect = vi.fn()
		await act(async () =>
			root.render(
				<MiniBrowser
					open
					onOpenChange={() => {}}
					rootPath='/Home'
					preselectOnOpen={false}
					selectionMode='folders'
					// Downloads is already in the list this picker adds to
					disabledPaths={['/Home', '/Home/Downloads']}
					onSelect={onSelect}
				/>,
			),
		)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})
	const row = (name: string) =>
		[...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
			(button) => button.textContent === name,
		)!
	const select = () =>
		[...document.querySelectorAll('button')].find((button) => button.textContent === 'mini-browser.select')!
	const click = (element: Element) => act(async () => (element as HTMLElement).click())

	test('one can’t be highlighted, and says so', async () => {
		expect(row('Downloads').getAttribute('aria-disabled')).toBe('true')
		expect(row('Documents').getAttribute('aria-disabled')).toBeNull()

		await click(row('Downloads'))
		expect(row('Downloads').getAttribute('aria-pressed')).toBe('false')
		expect(select().disabled).toBe(true)
	})

	test('picking another leaves the one before it highlighted', async () => {
		await click(row('Documents'))
		await click(row('Downloads'))
		expect(row('Documents').getAttribute('aria-pressed')).toBe('true')
		await click(select())
		expect(onSelect).toHaveBeenCalledExactlyOnceWith('/Home/Documents')
	})

	test('one still opens, and what is inside it can be picked', async () => {
		await act(async () =>
			row('Downloads').dispatchEvent(
				new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true}),
			),
		)
		expect(row('Downloads').getAttribute('aria-expanded')).toBe('true')
		expect(row('Installers').getAttribute('aria-disabled')).toBeNull()

		await click(row('Installers'))
		await click(select())
		expect(onSelect).toHaveBeenCalledExactlyOnceWith('/Home/Downloads/Installers')
	})
})
