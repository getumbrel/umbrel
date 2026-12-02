// @vitest-environment jsdom

import {act, Suspense, useState} from 'react'
import {flushSync} from 'react-dom'
import {createRoot, type Root} from 'react-dom/client'
import {ErrorBoundary} from 'react-error-boundary'
import {afterEach, describe, expect, test} from 'vitest'

import {lazyWithPreload} from './lazy-with-preload'

// React warns about act() unless the environment says it is a test one
const testEnvironment = globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}
testEnvironment.IS_REACT_ACT_ENVIRONMENT = true

function Hello() {
	return <p>hello</p>
}

// A component with state of its own, to tell a kept instance from a remounted one
function Counter() {
	const [count, setCount] = useState(0)
	return (
		<button type='button' onClick={() => setCount((c) => c + 1)}>
			{count}
		</button>
	)
}

let root: Root | undefined
afterEach(async () => {
	await act(async () => root?.unmount())
	root = undefined
})

// Renders into a fresh container and records every text the container showed
function mount() {
	const container = document.createElement('div')
	root = createRoot(container)
	const seen: string[] = []
	const observer = new MutationObserver(() => seen.push(container.textContent ?? ''))
	observer.observe(container, {childList: true, subtree: true, characterData: true})
	return {container, seen, root}
}

describe('lazyWithPreload', () => {
	test('preload calls the factory once and shares the load', async () => {
		let calls = 0
		const Lazy = lazyWithPreload(async () => {
			calls++
			return {default: Hello}
		})
		const first = Lazy.preload()
		const second = Lazy.preload()
		expect(first).toBe(second)
		await first
		expect(calls).toBe(1)
	})

	test('a preloaded component renders without ever showing the fallback', async () => {
		const Lazy = lazyWithPreload(async () => ({default: Hello}))
		await Lazy.preload()
		const {container, seen, root} = mount()
		await act(async () => {
			root.render(
				<Suspense fallback={<p>loading</p>}>
					<Lazy />
				</Suspense>,
			)
		})
		expect(container.textContent).toBe('hello')
		expect(seen).not.toContain('loading')
	})

	// A render that can't pause (a click's own update) used to suspend here: and
	// under act(), which never lets the microtask in that React's replay waits
	// for, it looped forever
	test('a preloaded component renders in a synchronous render', async () => {
		const Lazy = lazyWithPreload(async () => ({default: Hello}))
		await Lazy.preload()
		const {container, seen, root} = mount()
		flushSync(() => {
			root.render(
				<Suspense fallback={<p>loading</p>}>
					<Lazy />
				</Suspense>,
			)
		})
		expect(container.textContent).toBe('hello')
		expect(seen).not.toContain('loading')
	})

	test('an instance mounted before the load keeps its state once the load lands', async () => {
		let resolve!: (module: {default: typeof Counter}) => void
		const Lazy = lazyWithPreload(() => new Promise<{default: typeof Counter}>((r) => (resolve = r)))
		const {container, root} = mount()
		const tree = (label: string) => (
			<Suspense fallback={<p>loading</p>}>
				<span>{label}</span>
				<Lazy />
			</Suspense>
		)
		await act(async () => root.render(tree('a')))
		expect(container.textContent).toBe('loading')
		await act(async () => resolve({default: Counter}))
		expect(container.textContent).toBe('a0')
		await act(async () => container.querySelector('button')!.click())
		expect(container.textContent).toBe('a1')
		// The parent renders again after the load: the same instance, state kept
		await act(async () => root.render(tree('b')))
		expect(container.textContent).toBe('b1')
	})

	test('a load that fails during render is retried by the next mount', async () => {
		let calls = 0
		const Lazy = lazyWithPreload(async () => {
			calls++
			if (calls === 1) throw new Error('offline')
			return {default: Hello}
		})
		const {container, root} = mount()
		const tree = (attempt: number) => (
			<ErrorBoundary key={attempt} fallbackRender={() => <p>failed</p>}>
				<Suspense fallback={<p>loading</p>}>
					<Lazy />
				</Suspense>
			</ErrorBoundary>
		)
		await act(async () => root.render(tree(1)))
		// No retry loop: React's immediate re-render after the failure doesn't load again
		expect(container.textContent).toBe('failed')
		expect(calls).toBe(1)
		// "Try again" a moment later: the boundary mounts its content anew
		await new Promise((resolve) => setTimeout(resolve, 600))
		await act(async () => root.render(tree(2)))
		expect(container.textContent).toBe('hello')
		expect(calls).toBe(2)
	})

	test('a failed preload is forgotten so the next one tries again', async () => {
		let calls = 0
		const Lazy = lazyWithPreload(async () => {
			calls++
			if (calls === 1) throw new Error('offline')
			return {default: Hello}
		})
		await expect(Lazy.preload()).rejects.toThrow('offline')
		await expect(Lazy.preload()).resolves.toEqual({default: Hello})
		expect(calls).toBe(2)
	})
})
