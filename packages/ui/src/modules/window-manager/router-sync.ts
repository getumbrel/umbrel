import type {createBrowserRouter} from 'react-router-dom'

import {beginSwitch, close, coverHome, finishSwitch, jumpTo, open} from './presentation'
import {windowForPath} from './section-routes'
import {isSheetWindow, sectionForPath} from './sections'
import {noteFadeIn, noteFadeOut, noteFrontChange, slotElementFor} from './slot-registry'
import {nextWindowState, settleLeaving, useWindowStore} from './store'

// Navigations render as transitions, so React shows a new location only once
// everything under it is ready. The window can't wait for that: it has to answer
// in the frame the click, key or Back happened in. The router announces a
// navigation synchronously when it starts, so the window's target is taken from
// here, outside the transition, and the surface starts moving straight away. The
// content inside it still follows the transition.

// iPhone and iPad Safari draw their own back and forward swipes from a snapshot,
// so a window answering that history move with its exit would leave a second time
const IS_TOUCH_WEBKIT =
	typeof navigator !== 'undefined' &&
	navigator.vendor === 'Apple Computer, Inc.' &&
	typeof matchMedia !== 'undefined' &&
	matchMedia('(hover: none) and (pointer: coarse)').matches

// A history move this soon after a click or key came from our own UI (or the
// browser's buttons on a keyboard), not from a swipe
const INPUT_WINDOW_MS = 500
let lastInputAt = -Infinity
let lastInputWasKey = false
function noteInput(event: Event) {
	lastInputAt = performance.now()
	lastInputWasKey = event.type === 'keydown'
}

/** Whether the latest click or key was a key: a window closed from the keyboard hands focus back to the dock */
export function lastInputWasKeyboard() {
	return lastInputWasKey
}

function isSwipeNavigation(historyAction: string) {
	return IS_TOUCH_WEBKIT && historyAction === 'POP' && performance.now() - lastInputAt > INPUT_WINDOW_MS
}

let started = false

type Router = ReturnType<typeof createBrowserRouter>

export function startWindowRouterSync(router: Router) {
	if (started) return
	started = true

	if (typeof window !== 'undefined') {
		window.addEventListener('pointerdown', noteInput, {capture: true, passive: true})
		window.addEventListener('keydown', noteInput, {capture: true, passive: true})
	}

	// A cold load or a reload straight into a window: nothing was there to open
	// from, so it starts presented
	const initial = nextWindowState(useWindowStore.getState(), router.state.location.pathname, windowForPath)
	useWindowStore.setState(initial)
	if (isSheetWindow(initial.target)) jumpTo(1)

	router.subscribe((state) => {
		const before = useWindowStore.getState()
		const after = nextWindowState(before, state.location.pathname, windowForPath)
		if (after === before) return

		const wasSheet = isSheetWindow(before.target)
		const isSheet = isSheetWindow(after.target)
		const swipe = isSwipeNavigation(state.historyAction)

		// A full-screen route that isn't a window (Machines) keeps Home covered.
		// Said here, before the driver moves, so a window leaving for it doesn't
		// bring Home back for a beat before the route renders and covers it
		const {pathname} = state.location
		const routeCovered = pathname !== '/' && sectionForPath(pathname) === null
		if (routeCovered) coverHome(true)

		// The driver goes first: it may measure (where the window grows from), and
		// should do that before the store's subscribers change the page under it
		let closing: Promise<string> | undefined
		if (isSheet && !wasSheet) {
			if (swipe) jumpTo(1)
			else open({source: before.source ?? undefined})
		} else if (!isSheet && wasSheet && !swipe) {
			closing = close()
		}
		// And uncovered here, after a window has started opening over it, so a
		// route left before it ever rendered can't leave Home hidden
		if (!routeCovered) coverHome(false)

		// Another window's content comes to the front (a switch from the dock, a
		// shortcut, Back or Forward between windows, or a new window while one
		// closes): the content that was in front starts fading out in this very
		// task, so the input is answered in its own frame even when the incoming
		// window still has to mount
		if (isSheet && before.contentKey !== null && before.contentKey !== after.contentKey) {
			noteFadeOut(before.contentKey, beginSwitch(slotElementFor(before.contentKey)))
			noteFrontChange({switching: true})
			// A warm window has its content up already: it comes in from here too,
			// rather than a frame later with the host
			const incoming = slotElementFor(after.contentKey)
			if (after.contentKey && incoming?.dataset.slotMode === 'warm') {
				incoming.dataset.slotMode = 'front'
				incoming.inert = false
				noteFadeIn(after.contentKey, finishSwitch(incoming))
			}
		} else if (isSheet && !wasSheet) {
			noteFrontChange({switching: false})
		}

		useWindowStore.setState(after)

		if (!isSheet && wasSheet) {
			const leaving = after.leavingKey
			const done = () => {
				const now = useWindowStore.getState()
				// Reopened in the meantime: that content is in front again
				if (now.leavingKey !== leaving || isSheetWindow(now.target)) return
				useWindowStore.setState(settleLeaving(now))
			}
			if (swipe) {
				jumpTo(0)
				done()
				return
			}
			closing?.then((result) => {
				if (result === 'finished') done()
			})
		}
		// Window to window: the surface stays; window-host.tsx crossfades the content
	})
}

/** For the host, once a crossfade between two slots has played out */
export function settleCrossfade(leaving: string) {
	const now = useWindowStore.getState()
	if (now.leavingKey !== leaving) return
	useWindowStore.setState(settleLeaving(now))
}
