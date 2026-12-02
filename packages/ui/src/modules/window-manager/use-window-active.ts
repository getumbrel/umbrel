import {useCallback} from 'react'

import {useIsFrontWindow} from './slot-context'
import {useWindowStore} from './store'

/**
 * For a window-level keyboard shortcut: a check, made when the key arrives,
 * of whether it may act. Its window must be the one in front and not on its way
 * out. A window keeps its content alive while it leaves and while hidden, and a
 * shortcut of its own must not act for it then. Read at the moment of the key
 * rather than rendered, so a window opening or closing re-renders nothing that
 * holds a shortcut.
 */
export function useWindowActiveCheck(): () => boolean {
	const front = useIsFrontWindow()
	return useCallback(() => front && useWindowStore.getState().phase !== 'dismissing', [front])
}
