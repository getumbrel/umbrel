// @vitest-environment jsdom

import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {beforeEach, expect, test, vi} from 'vitest'

const load = () => import('./only-mine')

beforeEach(() => {
	;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
	localStorage.clear()
	vi.resetModules()
})

test('a library nobody narrowed asks for nothing more than it always did', async () => {
	const {isOnlyMine, mineFilter} = await load()
	expect(isOnlyMine()).toBe(false)
	expect(mineFilter()).toStrictEqual({})
})

test('only mine is told to everything that asks, and kept for the next visit', async () => {
	const {isOnlyMine, mineFilter, useOnlyMine} = await load()
	// Two places that show it, and the way either changes it
	const shown: boolean[] = [false, false]
	let set!: (next: boolean) => void
	function Reader({index}: {index: number}) {
		const [value, write] = useOnlyMine()
		shown[index] = value
		set = write
		return null
	}
	const root = createRoot(document.createElement('div'))
	act(() =>
		root.render(
			<>
				<Reader index={0} />
				<Reader index={1} />
			</>,
		),
	)
	expect(shown).toStrictEqual([false, false])

	act(() => set(true))
	expect(shown).toStrictEqual([true, true])
	expect(isOnlyMine()).toBe(true)
	expect(mineFilter()).toStrictEqual({mine: true})
	expect(localStorage.getItem('photos:only-mine')).toBe('true')

	// The next visit starts as this one was left
	vi.resetModules()
	expect((await load()).isOnlyMine()).toBe(true)

	act(() => set(false))
	expect(shown).toStrictEqual([false, false])
	expect(mineFilter()).toStrictEqual({})
	expect(localStorage.getItem('photos:only-mine')).toBeNull()
	act(() => root.unmount())
})
