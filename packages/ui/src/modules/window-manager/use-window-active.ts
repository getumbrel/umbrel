import {useCallback, useContext} from 'react'

import {SlotContext} from './slot-context'
import {useWindowStore} from './store'

/**
 * For a window-level keyboard shortcut: a check, made when the key arrives,
 * of whether it may act. Its window must be the one in front and not on its way
 * out. A window keeps its content alive while it leaves and while hidden, and a
 * shortcut of its own must not act for it then. Read at the moment of the key
 * rather than rendered, so a window opening or closing re-renders nothing that
 * holds a shortcut.
 *
 * The store is the authority at key time: it learns of a close or a switch in
 * the input's own task, while the slot's `front` only follows once the window
 * view re-renders, a few frames (or a slow render) later. A key pressed in
 * between, Cmd+Backspace after closing Files say, must not reach the window
 * that is leaving.
 */
export function useWindowActiveCheck(): () => boolean {
	const slot = useContext(SlotContext)
	const id = slot?.id ?? null
	const front = slot?.front ?? true
	return useCallback(() => {
		if (!front) return false
		// Outside any window: nothing to leave
		if (id === null) return true
		const {target, phase} = useWindowStore.getState()
		return target === id && phase !== 'dismissing'
	}, [front, id])
}
