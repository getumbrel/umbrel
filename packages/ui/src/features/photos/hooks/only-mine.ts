import {useSyncExternalStore} from 'react'

// Whether the library shows what others share with it or only its owner's
// photos: a preference of this device, kept like the tile size is. Read by
// everything that asks the server about the library as a whole (lists,
// counts, the map, covers, and what is warmed before Photos opens), so it
// lives outside React and imports nothing: the same answer for a hook and
// for a request made from an engine.
const ONLY_MINE_STORAGE_KEY = 'photos:only-mine'
const listeners = new Set<() => void>()
let onlyMine: boolean | undefined

export function isOnlyMine() {
	if (onlyMine === undefined) {
		try {
			onlyMine = localStorage.getItem(ONLY_MINE_STORAGE_KEY) === 'true'
		} catch {
			onlyMine = false
		}
	}
	return onlyMine
}

function writeOnlyMine(next: boolean) {
	if (next === isOnlyMine()) return
	onlyMine = next
	try {
		if (next) localStorage.setItem(ONLY_MINE_STORAGE_KEY, 'true')
		else localStorage.removeItem(ONLY_MINE_STORAGE_KEY)
	} catch {
		// Private mode etc.: the preference just doesn't persist
	}
	for (const listener of listeners) listener()
}

function subscribe(listener: () => void) {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

// What a request about the whole library adds to its filter: nothing, or
// `mine`. Only ever `true` or absent, so a library nobody shares into asks
// exactly what it always asked.
export const mineFilter = (): {mine?: true} => (isOnlyMine() ? {mine: true} : {})

export function useOnlyMine() {
	const value = useSyncExternalStore(subscribe, isOnlyMine)
	return [value, writeOnlyMine] as const
}
