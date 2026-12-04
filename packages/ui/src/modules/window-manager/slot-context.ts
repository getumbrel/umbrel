import {createContext, useContext} from 'react'

import type {WindowId} from './sections'

// Kept apart from window-slot.tsx so a feature's keyboard hook can ask whether
// its window is in front without pulling the whole window layer into its imports
export const SlotContext = createContext<{id: WindowId; front: boolean} | null>(null)

/**
 * Whether the window this is rendered in is the one in front. A window keeps
 * its content alive while it leaves and while it is hidden; a keyboard shortcut
 * of its own must not act for it then. Outside any window it is always true.
 */
export function useIsFrontWindow() {
	return useContext(SlotContext)?.front ?? true
}
