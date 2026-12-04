import {IsRestoringProvider, useIsRestoring} from '@tanstack/react-query'
import {startTransition, useContext, useEffect, useLayoutEffect, useState, type ReactNode} from 'react'

import {hasSectionData, retainSectionData} from '@/modules/prefetch/data'

import {SlotContext} from './slot-context'

// Past the open (the presentation spring settles in about 0.32 s)
const GO_LIVE_AFTER_MS = 450

/**
 * Keeps the queries of a window rendered ahead quiet until it is in front and
 * has finished arriving.
 *
 * Rendered ahead (warm), a window reads what the warm-up put in the cache but
 * doesn't subscribe to it: none of its polls run (Files has a dozen, every 5
 * to 30 s) and no answer re-renders a window nobody can see. This is
 * react-query's own switch for "not live yet" (`IsRestoringProvider`, made for
 * cache restoration): under it a query renders what is cached and neither
 * fetches nor subscribes.
 *
 * Going live re-renders every component with a query and subscribes each one
 * (refreshing what has gone stale). That is about 120 ms of main thread for
 * Files, so it waits until the window has arrived and the page is idle, or
 * until the person first touches the window, whichever comes first. Until
 * then the window shows what was warmed.
 *
 * Held queries have no observers, so what the warm-up filled is kept in the
 * cache for as long as the hold lasts (retainSectionData): otherwise react-query
 * collects it after its gcTime and a window opened later renders from an empty
 * cache. And a window that comes to the front on a page its warm-up didn't
 * cover, or missing any of that data, goes live in the same commit, before
 * anything is painted: a held query with no data reads as idle rather than
 * loading, and the window would show an empty folder instead of loading one.
 */
export function SlotQueries({warm, children}: {warm: boolean; children: ReactNode}) {
	const [held, setHeld] = useState(warm)
	const id = useContext(SlotContext)?.id

	useEffect(() => {
		if (!held || !id) return
		return retainSectionData(id)
	}, [held, id])

	useLayoutEffect(() => {
		if (warm || !held || !id) return
		// The router has already moved the URL when a window is brought to the front
		if (!hasSectionData(id, window.location.pathname)) setHeld(false)
	}, [warm, held, id])
	useEffect(() => {
		if (!held || warm) return
		let idle: number | undefined
		const goLive = () => {
			cleanup()
			startTransition(() => setHeld(false))
		}
		const timer = setTimeout(() => {
			idle = 'requestIdleCallback' in window ? requestIdleCallback(goLive, {timeout: 1000}) : undefined
			if (idle === undefined) goLive()
		}, GO_LIVE_AFTER_MS)
		// A press or key before then means the window is in use: its queries
		// must be live for what that asks (a folder opened, a search typed).
		const options = {capture: true, once: true} as const
		window.addEventListener('pointerdown', goLive, options)
		window.addEventListener('keydown', goLive, options)
		// Back or Forward within the window opens a page the warm-up didn't cover
		window.addEventListener('popstate', goLive, options)
		function cleanup() {
			clearTimeout(timer)
			if (idle !== undefined && 'cancelIdleCallback' in window) cancelIdleCallback(idle)
			window.removeEventListener('pointerdown', goLive, options)
			window.removeEventListener('keydown', goLive, options)
			window.removeEventListener('popstate', goLive, options)
		}
		return cleanup
	}, [held, warm])
	return <IsRestoringProvider value={held}>{children}</IsRestoringProvider>
}

/**
 * Whether live server traffic may start here. False inside a window rendered
 * ahead that hasn't been in front yet (see SlotQueries); true everywhere else.
 * tRPC subscriptions aren't react-query queries, so the hold above doesn't
 * reach them: a subscription in a window that can be rendered ahead adds this
 * to its `enabled`. Nothing is missed while it waits: going live refetches the
 * window's queries, which is what the events would have triggered.
 */
export function useSlotLive() {
	return !useIsRestoring()
}
