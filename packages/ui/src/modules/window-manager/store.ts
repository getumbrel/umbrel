import {create} from 'zustand'

import {isSheetWindow, sectionForPath, type WindowId} from './sections'

export {sectionForPath, type WindowId} from './sections'

export type WindowPhase = 'hidden' | 'presenting' | 'presented' | 'dismissing'

export type WindowState = {
	/** The window the URL asks for, set as the router takes the new location, before React renders it (see router-sync.ts) */
	target: WindowId | null
	/** The window whose content is in front: the target, or the last one while it leaves */
	contentKey: WindowId | null
	/** A window whose content is on its way out: closing, or fading under the next one */
	leavingKey: WindowId | null
	/** How far the surface is presented. Written by the motion driver (presentation.ts) */
	phase: WindowPhase
	/** Where the last open was asked for (a dock icon, a widget), so the window grows from there */
	source: DOMRect | null
	setSource: (source: DOMRect | null) => void
	setPhase: (phase: WindowPhase) => void
}

export const useWindowStore = create<WindowState>()((set) => ({
	target: null,
	contentKey: null,
	leavingKey: null,
	phase: 'hidden',
	source: null,
	setSource: (source) => set({source}),
	setPhase: (phase) => set({phase}),
}))

/**
 * The state after the URL moves to `pathname`. Pure, so the transitions can be
 * tested on their own. The window manager owns target, contentKey and
 * leavingKey; phase and source belong to the motion driver and the dock.
 */
export function nextWindowState(
	state: Pick<WindowState, 'target' | 'contentKey' | 'leavingKey'>,
	pathname: string,
	/** Which window a path is; by default its section, whatever follows the prefix */
	windowFor: (pathname: string) => WindowId | null = sectionForPath,
): Pick<WindowState, 'target' | 'contentKey' | 'leavingKey'> {
	const target = windowFor(pathname)
	if (target === state.target) return state

	// Leaving the sheet, for Home or for a window that isn't a sheet (the widget
	// editor): the content stays in front, frozen, while the surface closes
	if (!isSheetWindow(target)) {
		// Only the keys this owns: `state` may be the whole store, read before the
		// driver moved, and spreading it would write a stale phase back over the
		// one the close just set
		return {target, contentKey: state.contentKey, leavingKey: state.contentKey ?? state.leavingKey}
	}

	// Another window: the one in front fades out under it. Coming back to a window
	// that was on its way out simply takes it back
	const leavingKey = state.contentKey !== null && state.contentKey !== target ? state.contentKey : null
	return {target, contentKey: target, leavingKey}
}

/** The leaving content has finished animating out */
export function settleLeaving(
	state: Pick<WindowState, 'target' | 'contentKey' | 'leavingKey'>,
): Partial<Pick<WindowState, 'contentKey' | 'leavingKey'>> {
	if (state.leavingKey === null) return {}
	// Closed for good: nothing is in front any more
	if (!isSheetWindow(state.target)) return {leavingKey: null, contentKey: null}
	return {leavingKey: null}
}
