// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {confirmMerge} from '@/features/photos/components/people/merge-confirm'
import {MergeDialog} from '@/features/photos/components/people/merge-dialog'

vi.mock('react-i18next', () => ({
	useTranslation: () => ({
		t: (key: string, options?: {name?: string; formattedCount?: string}) =>
			[key, options?.formattedCount, options?.name].filter(Boolean).join(' '),
		i18n: {language: 'en', dir: () => 'ltr'},
	}),
}))
// A face is a thumbnail, and needs Photos around it: nobody here has a cover
vi.mock('@/features/photos/components/people/person-avatar', () => ({PersonAvatar: () => null}))
// ... and their other faces are read from the library, which is not here either
vi.mock('@/features/photos/components/people/person-faces', () => ({usePersonFaces: () => undefined}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const person = (id: string, name?: string, count = 1) => ({id, name, count})

describe('merge dialog', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>
	beforeEach(async () => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
		vi.stubGlobal('matchMedia', (query: string) => ({
			matches: false,
			media: query,
			addEventListener() {},
			removeEventListener() {},
			addListener() {},
			removeListener() {},
		}))
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
		await act(async () => root.render(<MergeDialog />))
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})
	const button = (name: string) => [...document.querySelectorAll('button')].find((b) => b.textContent === name)
	const click = (element: Element | undefined) => act(async () => (element as HTMLElement).click())
	// (In a box: an async function that returned the promise would wait for the answer)
	const ask = async (question: Parameters<typeof confirmMerge>[0]) => {
		let answer!: Promise<string | null>
		await act(async () => void (answer = confirmMerge(question)))
		return {answer}
	}
	const title = () => document.querySelector('[role="dialog"] h2')?.textContent
	const menuItems = () => [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')]
	// (A menu opens on the press, not the click)
	const openMenu = () =>
		act(async () => {
			const trigger = document.querySelector('[role="dialog"] [aria-haspopup="menu"]')!
			trigger.dispatchEvent(new MouseEvent('pointerdown', {bubbles: true, button: 0}))
		})

	test('asks nothing until asked', () => {
		expect(document.querySelector('[role="dialog"]')).toBe(null)
	})

	test('merges into the one with a name, and counts those joining them', async () => {
		const {answer} = await ask({people: [person('a', undefined, 40), person('maya', 'Maya', 3), person('b')]})
		expect(title()).toBe('photos-people.merge-confirm-title-named 2 Maya')
		// One name is no choice
		expect(document.querySelector('[aria-haspopup="menu"]')).toBe(null)
		await click(button('photos-people.merge'))
		expect(await answer).toBe('maya')
	})

	test('with nobody named, merges into whoever is in most photos and counts everyone', async () => {
		const {answer} = await ask({people: [person('a', undefined, 4), person('b', undefined, 40), person('c')]})
		expect(title()).toBe('photos-people.merge-confirm-title 3')
		await click(button('photos-people.merge'))
		expect(await answer).toBe('b')
	})

	test('one person joining someone named is said as that', async () => {
		await ask({people: [person('a'), person('maya', 'Maya')]})
		expect(title()).toBe('photos-people.merge-confirm-title-named-single Maya')
	})

	test('cancel merges nobody', async () => {
		const {answer} = await ask({people: [person('a'), person('b')]})
		await click(button('cancel'))
		expect(await answer).toBe(null)
	})

	test('people with different names: Merge is a menu of the names to keep', async () => {
		const {answer} = await ask({people: [person('maya', 'Maya', 13), person('mom', 'Mom', 6), person('a')]})
		// Nobody is named as remaining until one is chosen
		expect(title()).toBe('photos-people.merge-confirm-title 3')
		expect(menuItems()).toEqual([])
		await openMenu()
		expect(menuItems().map((item) => item.textContent)).toEqual([
			'photos-people.merge-into Maya',
			'photos-people.merge-into Mom',
		])
		await click(menuItems()[1])
		expect(await answer).toBe('mom')
	})

	test('opening the menu merges nobody', async () => {
		const {answer} = await ask({people: [person('maya', 'Maya', 13), person('mom', 'Mom', 6)]})
		await openMenu()
		await click(button('cancel'))
		expect(await answer).toBe(null)
	})

	test('where who remains is already decided, no name is offered instead', async () => {
		const {answer} = await ask({people: [person('mom', 'Mom', 60), person('maya', 'Maya', 3)], into: 'maya'})
		expect(title()).toBe('photos-people.merge-confirm-title-named-single Maya')
		expect(document.querySelector('[aria-haspopup="menu"]')).toBe(null)
		await click(button('photos-people.merge'))
		expect(await answer).toBe('maya')
	})
})
