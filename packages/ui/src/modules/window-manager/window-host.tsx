import {startTransition, useCallback, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {parsePath, useLocation, useNavigate, type Location} from 'react-router-dom'

import {DialogCloseButton} from '@/components/ui/dialog-close-button'
import {Sheet, SheetContent} from '@/components/ui/sheet'
import {useFilesStore} from '@/features/files/store/use-files-store'
import {getFilesEntryPath} from '@/features/files/utils/last-files-path'
import {prefetchSection} from '@/modules/prefetch'
import {usePauseWallpaperVideo} from '@/providers/wallpaper'
import {trpcReact} from '@/trpc/trpc'
import {withoutDialog} from '@/utils/dialog'

import {beginSwitch, finishSwitch, registerSurface, revealContent} from './presentation'
import {lastInputWasKeyboard, settleCrossfade} from './router-sync'
import {windowForPath} from './section-routes'
import {isSheetWindow, type WindowId} from './sections'
import {fadeInOf, fadeOutOf} from './slot-registry'
import {useWindowStore, type WindowState} from './store'
import {whenSlotReady, WindowSlot, type SlotMode} from './window-slot'

// Windows rendered ahead, fresh, once Home has settled, so opening them is a
// reveal rather than a mount. Files stays running ('warm': shown in the very
// frame it is asked for). A window rendered ahead and then used is let go once
// it leaves, and rendered fresh again: reopening is instant, and starts where
// staging would (no viewer, selection or menu left over).
//
// Settings was measured both ways and is not rendered ahead: kept running it
// polls its live system stats all session (about +8 requests and +1 s of main
// thread per 30 s on Home); kept hidden, showing it restyled its 2,250 elements
// in one 356 ms task, three times what mounting it cold costs
const AHEAD: WindowId[] = ['files']
const AHEAD_DELAY_MS = 2000

/**
 * Where a window that is leaving stays while it animates out: its last place,
 * less any dialog it had open (`?dialog=`, or a Settings dialog's own path), so
 * the dialog closes with the window rather than riding over what comes next
 */
const frozenLocations = new WeakMap<Location, Location>()
function frozen(location: Location): Location {
	let copy = frozenLocations.get(location)
	if (!copy) {
		const search = withoutDialog(new URLSearchParams(location.search)).toString()
		const stripped = search ? `?${search}` : ''
		const pathname = /^\/settings\/./.test(location.pathname) ? '/settings' : location.pathname
		copy =
			stripped === location.search && pathname === location.pathname
				? location
				: {...location, pathname, search: stripped}
		frozenLocations.set(location, copy)
	}
	return copy
}

function isEditable(target: EventTarget | null) {
	return (
		target instanceof Element &&
		!!target.closest('input, textarea, select, [contenteditable=""], [contenteditable="true"]')
	)
}

type WindowView = Pick<WindowState, 'target' | 'contentKey' | 'leavingKey'>

function viewOf(state: WindowView): WindowView {
	return {target: state.target, contentKey: state.contentKey, leavingKey: state.leavingKey}
}

function isSameView(a: WindowView, b: WindowView) {
	return a.target === b.target && a.contentKey === b.contentKey && a.leavingKey === b.leavingKey
}

/**
 * The window store, a frame late and as a transition. The click, key or Back
 * that changes it has one job in its own task: start the surface moving
 * (router-sync.ts). Showing a window's kept-alive content, mounting a new one
 * or swapping two is React work, and done in the same task it would hold back
 * the frame the motion starts in. So the host hears about it once that frame
 * has been drawn, and renders it in a transition that yields.
 */
function useDeferredWindowView(): WindowView {
	const [view, setView] = useState(() => viewOf(useWindowStore.getState()))
	useEffect(() => {
		let frame = 0
		let cancelled = false
		const channel = new MessageChannel()
		channel.port1.onmessage = () => {
			if (cancelled) return
			const next = viewOf(useWindowStore.getState())
			startTransition(() => setView((current) => (isSameView(current, next) ? current : next)))
		}
		// A rAF callback runs before its frame is drawn, and a message posted from
		// it is handled after: the moment the frame that started the motion is out
		const afterNextPaint = () => {
			cancelAnimationFrame(frame)
			frame = requestAnimationFrame(() => channel.port2.postMessage(null))
		}
		const unsubscribe = useWindowStore.subscribe((state, previous) => {
			if (!isSameView(viewOf(state), viewOf(previous))) afterNextPaint()
		})
		// Anything that changed between the first render and now
		afterNextPaint()
		return () => {
			cancelled = true
			unsubscribe()
			cancelAnimationFrame(frame)
			channel.port1.close()
		}
	}, [])
	return view
}

/**
 * The sheet: one surface for every window (Files, Photos, the App Store,
 * Settings), mounted once for the session. The router tells the window manager
 * where to go (router-sync.ts); the surface's motion is presentation.ts; this
 * renders the surface and each window's content in it, keeps recent windows
 * alive while hidden, and lets a window's content stay on screen while it
 * leaves.
 */
export function WindowHost() {
	const {t} = useTranslation()
	const {target, contentKey, leavingKey} = useDeferredWindowView()
	const location = useLocation()
	const navigate = useNavigate()
	const isOpen = isSheetWindow(target)

	// Where each window was last in front, as committed. Written after a render
	// has reached the screen, never during one: a render that React throws away
	// (a switch to a slow window, taken back before it lands) must leave no trace
	// here, or that window would be mounted only to fade out
	const lastLocations = useRef(new Map<WindowId, Location>())
	const liveSection = windowForPath(location.pathname)
	useLayoutEffect(() => {
		if (isSheetWindow(liveSection)) lastLocations.current.set(liveSection, location)
	}, [liveSection, location])

	const ahead = useAheadWindows(contentKey, leavingKey)
	// A window rendered ahead afresh has no last place yet: anything from an
	// earlier visit is history, and its fresh copy is where it is
	useLayoutEffect(() => {
		for (const id of ahead.ids) if (liveSection !== id) lastLocations.current.delete(id)
		// Only when a fresh copy appears
	}, [ahead.locations])

	function modeFor(id: WindowId): SlotMode {
		if (id === contentKey && isOpen) return 'front'
		if (id === contentKey || id === leavingKey) return 'leaving'
		return 'warm'
	}

	function locationFor(id: WindowId): Location | null {
		const mode = modeFor(id)
		if (mode === 'front' && id === liveSection) return location
		const last = lastLocations.current.get(id)
		// Shown before the URL's own render has caught up: where it last was in
		// front (the content it is leaving with), or, opened in the click from a
		// fresh copy rendered ahead, where that copy was rendered
		if (mode === 'front' || mode === 'leaving') return last ? frozen(last) : (ahead.locations[id] ?? null)
		return ahead.locations[id] ?? null
	}

	// A window that was never on screen (a switch to it taken back before it
	// landed) has nothing to leave with, and isn't mounted just to fade out
	const ids = [...new Set([contentKey, leavingKey, ...ahead.ids])]
		.filter(isSheetWindow)
		.filter((id) => modeFor(id) !== 'leaving' || locationFor(id) !== null)

	// Slot elements, for the crossfade. Refs, not state: they don't render anything
	const slotElements = useRef(new Map<WindowId, HTMLDivElement>())
	const slotRefs = useRef(new Map<WindowId, (element: HTMLDivElement | null) => void>())
	const slotRef = (id: WindowId) => {
		let ref = slotRefs.current.get(id)
		if (!ref) {
			ref = (element) => {
				if (element) slotElements.current.set(id, element)
				else slotElements.current.delete(id)
			}
			slotRefs.current.set(id, ref)
		}
		return ref
	}

	// A new window in front. From Home, it simply shows (and its content fades
	// in by itself if it commits late, see window-slot.tsx). In a switch, the
	// outgoing window began fading out in the input's own task (router-sync.ts);
	// the incoming one comes in once it is up, and the outgoing one is let go
	// once its fade has played
	useLayoutEffect(() => {
		if (!contentKey || !isOpen) return
		const incoming = slotElements.current.get(contentKey) ?? null
		if (!leavingKey) {
			revealContent(incoming)
			return
		}
		const leaving = leavingKey
		const out = fadeOutOf(leaving) ?? beginSwitch(slotElements.current.get(leaving) ?? null)
		const into = fadeInOf(contentKey) ?? finishSwitch(incoming, {ready: whenSlotReady(contentKey)})
		Promise.all([out, into]).then(() => settleCrossfade(leaving))
		// The surface's open/close is the store's business (router-sync.ts); only
		// a change of window in front starts a switch
	}, [contentKey, leavingKey])

	// The sheet is named for what is in it: the page's own title or heading where
	// it has one (an app's name on its page), else the window's name. Written to the
	// element, as the title is only known once the page has rendered
	useLayoutEffect(() => {
		const surface = surfaceRef.current
		if (!surface) return
		let cancelled = false
		const name = () => {
			if (cancelled) return
			const slot = contentKey ? slotElements.current.get(contentKey) : null
			// The window's title (Radix's), else the page's main heading (an app's name)
			const title = (slot?.querySelector('h2[id^="radix-"]') ?? slot?.querySelector('h1'))?.textContent?.trim()
			surface.setAttribute('aria-label', title || t(contentKey ? WINDOW_TITLE_KEYS[contentKey] : 'umbrelos'))
		}
		name()
		const waiting = new AbortController()
		if (contentKey) void whenSlotReady(contentKey, waiting.signal).then(() => requestAnimationFrame(name))
		return () => {
			cancelled = true
			waiting.abort()
		}
	}, [contentKey, location, t])

	// Files keeps its viewer and selection in a store of its own, which outlives
	// the window. They go as Files does: a viewer portals over everything, so it
	// would otherwise ride over what comes next, and the Files rendered ahead
	// afterwards would show it again over Home
	const filesShown = contentKey === 'files' && isOpen
	const wasFilesShown = useRef(filesShown)
	useEffect(() => {
		if (wasFilesShown.current && !filesShown) {
			useFilesStore.setState({viewerItem: null, viewerMode: null, selectedItems: [], isSelectingOnMobile: false})
		}
		wasFilesShown.current = filesShown
	}, [filesShown])

	// Only the wallpaper's margins show around the sheet
	usePauseWallpaperVideo(isOpen)

	// A sticky header brings its own close button; the window's own steps aside
	const [stickyHeaderShown, setStickyHeaderShown] = useState<Partial<Record<WindowId, boolean>>>({})
	const stickyHeaderCallbacks = useRef(new Map<WindowId, (show: boolean) => void>())
	const onStickyHeader = (id: WindowId) => {
		let callback = stickyHeaderCallbacks.current.get(id)
		if (!callback) {
			callback = (show) => setStickyHeaderShown((shown) => (shown[id] === show ? shown : {...shown, [id]: show}))
			stickyHeaderCallbacks.current.set(id, callback)
		}
		return callback
	}
	const showCloseButton = !(contentKey && stickyHeaderShown[contentKey])

	const surfaceRef = useRef<HTMLDivElement | null>(null)
	const backdropRef = useRef<HTMLDivElement | null>(null)
	const setSurface = useCallback((element: HTMLDivElement | null) => {
		surfaceRef.current = element
		registerSurface(element)
	}, [])

	// Whether the sheet takes input follows the store at once, not the deferred
	// view: a window on its way out lets taps through to Home from its first
	// frame, and one on its way in takes them from its first. Plain attributes
	// written straight to the elements, so it costs the click no render
	useLayoutEffect(() => {
		const apply = (state: WindowView) => {
			const open = isSheetWindow(state.target)
			const surface = surfaceRef.current
			if (surface) {
				// The window's state goes on its own attribute, not `data-state`: rules
				// anywhere that key on `[data-state]` make the browser restyle every
				// element in the window when it flips (about 1,500 with Files open),
				// which would land in the very frame the motion starts in
				surface.dataset.window = open ? 'open' : 'closed'
				// Taps go through a closing window from its first frame. pointer-events
				// is cheap to flip on a big tree; inert restyles all of it, so a closing
				// window turns inert once it is out of sight (below), and an opening one
				// stops being inert a frame after the click, never in it
				surface.style.pointerEvents = open ? '' : 'none'
				if (open)
					requestAnimationFrame(() => {
						if (!isSheetWindow(useWindowStore.getState().target)) return
						surface.inert = false
						surface.removeAttribute('aria-hidden')
					})
			}
			if (backdropRef.current) backdropRef.current.style.pointerEvents = open ? '' : 'none'

			// A warm window opened from Home comes to the front in this very frame:
			// it only has to be shown, which is two attributes and no React work.
			// (Switching between windows is a crossfade, which the host starts.)
			if (open && state.target && state.leavingKey === null) {
				const element = slotElements.current.get(state.target)
				if (element?.dataset.slotMode === 'warm') {
					element.dataset.slotMode = 'front'
					element.inert = false
					revealContent(element)
				}
			}
		}
		apply(useWindowStore.getState())
		const hideIfClosed = (state: WindowState) => {
			const surface = surfaceRef.current
			if (!surface || isSheetWindow(state.target) || state.phase !== 'hidden') return
			surface.inert = true
			surface.setAttribute('aria-hidden', 'true')
		}
		hideIfClosed(useWindowStore.getState())
		return useWindowStore.subscribe((state, previous) => {
			if (state.phase !== previous.phase) hideIfClosed(state)
			if (state.target !== previous.target || state.contentKey !== previous.contentKey) apply(state)
			if (isSheetWindow(previous.target) && !isSheetWindow(state.target)) returnFocus(previous.target)
		})
	}, [])

	// Focus inside a window on its way out is dropped by the browser once the
	// window is inert. Closed from the keyboard (Escape, or Enter on the close
	// button), it goes back to the window's own dock icon, so the keyboard
	// carries on from where the window came from. After the first frame of the
	// close, never in the click or key's own task
	const returnFocus = (closed: WindowId) => {
		if (!lastInputWasKeyboard()) return
		requestAnimationFrame(() =>
			requestAnimationFrame(() => {
				const active = document.activeElement
				if (active && active !== document.body && !surfaceRef.current?.contains(active)) return
				document.querySelector<HTMLElement>(`a[href="${DOCK_HREFS[closed]}"]`)?.focus({preventScroll: true})
			}),
		)
	}

	const closeWindow = () => {
		// Already on its way out (a second tap on the backdrop, say): nothing to add
		if (!isSheetWindow(useWindowStore.getState().target)) return
		navigate('/')
	}

	// Escape closes the topmost layer. Listened to on the way back up from the
	// target, so the dialogs and menus above the window (Radix listens on the way
	// down, and marks the key as handled when it closes one) and Photos' own
	// selection (on the window, on the way down) all get it first. The window
	// keeps it while someone is typing or composing, and while Files holds a
	// selection, which Files' own listener lets go of
	const closeWindowRef = useRef(closeWindow)
	closeWindowRef.current = closeWindow
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || event.defaultPrevented || event.isComposing) return
			if (!isSheetWindow(useWindowStore.getState().target)) return
			if (event.metaKey || event.ctrlKey || event.altKey || event.shiftKey) return
			if (isEditable(event.target) || filesHoldsEscape(useWindowStore.getState().contentKey)) return
			// A PhotoSwipe lightbox (the App Store's screenshots) listens on the
			// document too, but after this, so it would never get to close first
			if (document.querySelector('.pswp--open')) return
			event.preventDefault()
			closeWindowRef.current()
		}
		document.addEventListener('keydown', onKeyDown)
		return () => document.removeEventListener('keydown', onKeyDown)
	}, [])

	return (
		<Sheet open={isOpen} onOpenChange={(open) => !open && closeWindow()} modal={false}>
			{/* NOTE: If you change these width/max-width values, also update the
			    text editor width in features/files/components/file-viewer/text-viewer/index.tsx
			    which derives its sizing from these same breakpoints. Photos listings
			    counter the desktop right padding (features/photos/components/listing/surface.tsx):
			    keep those in step too. */}
			<SheetContent
				ref={setSurface}
				side='bottom-zoom'
				// A plain element, not Radix's content: the sheet stays mounted while
				// closed, and a closed Radix content is still a dismissable layer that
				// would take every Escape (and outside click) pressed on Home
				plain
				// data-window, inert and aria-hidden are written as the store changes (above)
				className='mx-auto h-[calc(100dvh-var(--sheet-top))] max-w-[1320px] md:w-[calc(100vw-var(--safe-x)-25px-25px)] lg:h-[calc(100dvh-60px-var(--safe-top))] lg:w-[calc(100vw-var(--safe-x)-60px-60px)]'
				backdrop={<div ref={backdropRef} className='fixed inset-0 z-30' onClick={closeWindow} />}
				closeButton={showCloseButton ? <DialogCloseButton surface='sheet' /> : null}
			>
				{ids.map((id) => (
					<WindowSlot
						key={id}
						id={id}
						mode={modeFor(id)}
						location={locationFor(id)}
						slotRef={slotRef(id)}
						onShowStickyHeaderChange={onStickyHeader(id)}
					/>
				))}
			</SheetContent>
		</Sheet>
	)
}

// Each window's dock icon links here
const DOCK_HREFS: Record<WindowId, string> = {
	files: '/files',
	photos: '/photos',
	'app-store': '/app-store',
	'community-app-store': '/app-store',
	settings: '/settings',
	'edit-widgets': '/',
}

// What a window is called, for the sheet's accessible name
const WINDOW_TITLE_KEYS: Record<WindowId, string> = {
	files: 'files',
	photos: 'photos',
	'app-store': 'app-store.title',
	'community-app-store': 'app-store.title',
	settings: 'settings',
	'edit-widgets': 'umbrelos',
}

// Files lets go of a selection, ends selecting or calls off a drag with Escape
// (use-files-keyboard-shortcuts.ts). Only once there's nothing of that kind
// does Escape close the window
function filesHoldsEscape(contentKey: WindowId | null) {
	if (contentKey !== 'files') return false
	const {selectedItems, isSelectingOnMobile, draggedItems} = useFilesStore.getState()
	return selectedItems.length > 0 || isSelectingOnMobile || draggedItems.length > 0
}

/**
 * The windows rendered ahead (AHEAD) and where, once Home has been idle a
 * moment. One that comes to the front stops being ahead, so it unmounts once it
 * has left; it is then rendered ahead afresh on the next idle moment.
 */
function useAheadWindows(contentKey: WindowId | null, leavingKey: WindowId | null) {
	const {data: user} = trpcReact.user.get.useQuery()
	const utils = trpcReact.useUtils()
	const [locations, setLocations] = useState<Partial<Record<WindowId, Location>>>({})
	const userId = user?.userId
	const homePath = user?.homePath
	// The first copy waits for Home to settle; after that a fresh one is made as
	// soon as the last has gone (its window's close has landed), so reopening
	// soon after a close finds it there
	const [primed, setPrimed] = useState(false)

	// One that has been in front is no longer a fresh copy: it goes as soon as it
	// is neither in front nor leaving (never back to warm at its old place), and
	// is rendered afresh below. Noted once its time in front has committed
	const [used, setUsed] = useState<ReadonlySet<WindowId>>(() => new Set())
	useEffect(() => {
		if (contentKey && locations[contentKey] && !used.has(contentKey)) setUsed((set) => new Set(set).add(contentKey))
	}, [contentKey, locations, used])
	const isDone = (id: WindowId) => used.has(id) && id !== contentKey && id !== leavingKey
	useEffect(() => {
		const done = [...used].filter((id) => id !== contentKey && id !== leavingKey)
		if (done.length === 0) return
		setUsed((set) => new Set([...set].filter((id) => !done.includes(id))))
		setLocations((current) => {
			const next = {...current}
			done.forEach((id) => delete next[id])
			return next
		})
	}, [used, contentKey, leavingKey])

	useEffect(() => {
		if (!userId) return
		let cancelled = false
		const timers: ReturnType<typeof setTimeout>[] = []
		const idles: number[] = []
		AHEAD.forEach((id, index) => {
			if (locations[id] || used.has(id) || id === contentKey || id === leavingKey) return
			// Its code and first screen of data come first: until it is shown, it
			// renders from what is already in the cache. Mounting it is a transition,
			// so it yields to a click or key that lands meanwhile
			const render = () => {
				// Opened meanwhile (the click came before this idle moment): it is being
				// mounted for real, and warming its data now would only re-render it
				const now = useWindowStore.getState()
				if (now.contentKey === id || now.leavingKey === id) return
				// Where Files was last (a search keeps its query), read now: a window
				// that has just left wrote it on its way
				const {pathname, search} = parsePath(getFilesEntryPath({userId, homePath}))
				const at: Location = {pathname: pathname ?? '/', search: search ?? '', hash: '', state: null, key: 'ahead'}
				return prefetchSection(id, utils, {pathname: at.pathname}).then(() => {
					if (cancelled) return
					startTransition(() => {
						setLocations((current) => ({...current, [id]: at}))
						setPrimed(true)
					})
				})
			}
			if (primed) {
				timers.push(setTimeout(render, 0))
				return
			}
			timers.push(
				setTimeout(
					() => {
						if ('requestIdleCallback' in window) idles.push(requestIdleCallback(render, {timeout: 2000}))
						else render()
					},
					AHEAD_DELAY_MS * (index + 1),
				),
			)
		})
		return () => {
			cancelled = true
			timers.forEach(clearTimeout)
			// Safari has no idle callbacks (see above), so the name may not exist at all
			if ('cancelIdleCallback' in window) idles.forEach((id) => cancelIdleCallback(id))
		}
	}, [userId, homePath, utils, locations, used, contentKey, leavingKey, primed])

	const ids = AHEAD.filter((id) => locations[id] && !isDone(id))
	return {ids, locations}
}
