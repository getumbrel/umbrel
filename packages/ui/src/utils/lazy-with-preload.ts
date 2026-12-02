import {createElement, lazy, useState, type ComponentProps, type ComponentType} from 'react'

type Module<T> = {default: T}

// How long after a failed load a new mount starts a fresh one
const RETRY_AFTER_MS = 500

export type PreloadableComponent<T extends ComponentType<any>> = ComponentType<ComponentProps<T>> & {
	/** Starts loading the chunk, and resolves once it has. Repeat calls share one load. */
	preload: () => Promise<Module<T>>
}

/**
 * A lazy component with a `preload()` that warms the very load it renders from.
 *
 * `React.lazy` suspends on its first render even when its chunk arrived long
 * before: it asks for the module again and gets a promise back. React then
 * commits the nearest Suspense fallback and holds it for its 300 ms reveal
 * throttle. In a sheet that was a window rising empty and its content cutting
 * in as the rise ended.
 *
 * Here the module, once loaded, is kept, and a component that mounts after
 * that renders it directly: nothing suspends, in any kind of render. Only a
 * component that mounts before the module is in goes through `React.lazy`
 * (which suspends, as it would have anyway). Each mounted instance keeps the
 * path it started on, so its subtree is never swapped (and its state lost)
 * when the load completes. Refs are props in React 19, so they pass through.
 *
 * A failed load is forgotten, whether a preload or a render asked for it.
 * React.lazy keeps a failed import for good, so a dropped connection while a
 * window opened left it broken until a reload. Here the failure reaches the
 * error boundary once, and the next mount ("Try again", or opening the window
 * again) starts a fresh load.
 */
export function lazyWithPreload<T extends ComponentType<any>>(
	factory: () => Promise<Module<T>>,
): PreloadableComponent<T> {
	let loaded: T | undefined
	let promise: Promise<Module<T>> | undefined

	const load = () => {
		if (promise) return promise
		const attempt = factory()
		attempt.then(
			(module) => {
				loaded = module.default
			},
			() => {
				if (promise !== attempt) return
				promise = undefined
				failedAt = Date.now()
			},
		)
		promise = attempt
		return attempt
	}

	const makeLazy = () => lazy(load) as unknown as ComponentType<ComponentProps<T>>
	let Lazy = makeLazy()
	let failedAt: number | undefined

	// React.lazy keeps a failure, so a mount after one gets a new one. Not
	// straight away: React re-renders a suspended mount the moment its load
	// settles, and starting another load then would retry in a loop for as long
	// as the network is down. A mount a moment later is someone trying again.
	const lazyForMount = () => {
		if (failedAt !== undefined && Date.now() - failedAt > RETRY_AFTER_MS) {
			failedAt = undefined
			Lazy = makeLazy()
		}
		return Lazy
	}

	function Preloadable(props: ComponentProps<T>) {
		// Chosen once per mounted instance (see above)
		const [Component] = useState(() => loaded ?? lazyForMount())
		// createElement rather than JSX keeps this a .ts module
		return createElement(Component, props)
	}

	return Object.assign(Preloadable, {preload: load})
}
