import {Suspense, useCallback, useEffect, useLayoutEffect, useRef} from 'react'
import {ErrorBoundary} from 'react-error-boundary'
import {useTranslation} from 'react-i18next'
import type {Location} from 'react-router-dom'

import {ErrorBoundaryCardFallback} from '@/components/ui/error-boundary-card-fallback'
import {SheetTitle} from '@/components/ui/sheet'
import {SheetWindowContent} from '@/layouts/sheet'

import {CROSSFADE_READY_TIMEOUT_MS} from './presentation'
import {SECTION_PREFIX} from './section-routes'
import type {WindowId} from './sections'
import {SlotContext, useIsFrontWindow} from './slot-context'
import {SlotQueries} from './slot-queries'
import {frontChange, setSlotElement as registerSlotElement} from './slot-registry'
import {WindowRoutes} from './window-routes'

/**
 * - front: in front, taking input
 * - leaving: still showing while it animates out, no input
 * - warm: a fresh copy rendered ahead, running but not shown, so it can come to
 *   the front in the very frame it is asked for without React doing anything
 *   (window-host.tsx)
 */
export type SlotMode = 'front' | 'leaving' | 'warm'

// Whose content has committed, and who is waiting to hear about it. The host
// holds an incoming window back until its content is really there, so a
// switch never fades in an empty frame.
const mounted = new Set<WindowId>()
const waiters = new Map<WindowId, Set<() => void>>()

function release(id: WindowId) {
	const set = waiters.get(id)
	waiters.delete(id)
	set?.forEach((resolve) => resolve())
}

/**
 * Resolves once `id`'s content has committed, or when `signal` aborts or the
 * window goes away without its content ever arriving (an error, say), so a
 * waiter never outlives what it waits for.
 */
export function whenSlotReady(id: WindowId, signal?: AbortSignal): Promise<void> {
	if (mounted.has(id) || signal?.aborted) return Promise.resolve()
	return new Promise((resolve) => {
		const set = waiters.get(id) ?? new Set()
		const done = () => {
			set.delete(done)
			resolve()
		}
		set.add(done)
		waiters.set(id, set)
		signal?.addEventListener('abort', done, {once: true})
	})
}

// A window whose content commits this long after it came to the front was cold:
// its content fades in rather than cutting in
const LATE_CONTENT_MS = 50
const LATE_CONTENT_FADE_MS = 150

function ReadyMarker({id, contentRef}: {id: WindowId; contentRef: React.RefObject<HTMLDivElement | null>}) {
	const front = useIsFrontWindow()
	useLayoutEffect(() => {
		mounted.add(id)
		release(id)
		// A switch brings it in if it arrives while the switch still waits for it
		// (see finishSwitch); otherwise late content fades in by itself
		const {at, switching} = frontChange()
		const late = performance.now() - at
		if (front && late > LATE_CONTENT_MS && (!switching || late > CROSSFADE_READY_TIMEOUT_MS)) {
			contentRef.current?.animate([{opacity: 0}, {opacity: 1}], {
				duration: matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : LATE_CONTENT_FADE_MS,
				easing: 'cubic-bezier(0, 0, 0.2, 1)',
			})
		}
		return () => {
			mounted.delete(id)
		}
		// Only the moment the content arrives matters
	}, [id])
	return null
}

function SlotFallback() {
	const {t} = useTranslation()
	// Only for the cold path (code not yet loaded): the window's material is
	// already up, and its content fades in once it commits
	return <SheetTitle className='sr-only'>{t('loading')}</SheetTitle>
}

/**
 * One window's content inside the sheet, rendered at its own location: the URL
 * while it is in front, its last place while it animates out (with any dialog
 * stripped, so a dialog closes with its window), or where a fresh copy was
 * rendered ahead.
 */
export function WindowSlot({
	id,
	mode,
	location,
	slotRef,
	onShowStickyHeaderChange,
}: {
	id: WindowId
	mode: SlotMode
	location: Location | null
	slotRef: (element: HTMLDivElement | null) => void
	onShowStickyHeaderChange?: (show: boolean) => void
}) {
	const contentRef = useRef<HTMLDivElement>(null)
	const front = mode === 'front'
	const setSlotElement = useCallback(
		(element: HTMLDivElement | null) => {
			contentRef.current = element
			registerSlotElement(id, element)
			slotRef(element)
		},
		[slotRef, id],
	)

	// Gone without its content ever arriving: nobody waits for it any more
	useEffect(() => () => release(id), [id])

	return (
		<div
			ref={setSlotElement}
			data-window-slot={id}
			data-slot-mode={mode}
			// A window on its way out still shows, but takes no input
			inert={!front}
			// A warm window draws nothing until it is shown, and keeps what it has
			// laid out, so showing it is cheap. (Not visibility: hidden, which every
			// element inside inherits and has to be restyled for when it changes)
			className='absolute inset-0 data-[slot-mode=warm]:[content-visibility:hidden]'
		>
			<SlotContext value={{id, front}}>
				<SlotQueries warm={mode === 'warm'}>
					{location && (
						<SheetWindowContent
							location={location}
							active={front}
							scope={SECTION_PREFIX[id] ?? `/${id}`}
							onShowStickyHeaderChange={onShowStickyHeaderChange}
						>
							{/* Routes catch their own errors (window-routes.tsx); this catches the rest */}
							<ErrorBoundary FallbackComponent={ErrorBoundaryCardFallback} resetKeys={[location.pathname]}>
								<Suspense fallback={<SlotFallback />}>
									<WindowRoutes id={id} location={location} front={front} />
									<ReadyMarker id={id} contentRef={contentRef} />
								</Suspense>
							</ErrorBoundary>
						</SheetWindowContent>
					)}
				</SlotQueries>
			</SlotContext>
		</div>
	)
}
