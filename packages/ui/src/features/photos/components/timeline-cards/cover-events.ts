// What the rest of Photos tells Years and Months' covers: a change made in
// this session, which a card should show at once, and the moments the
// library may have changed behind its back. Its own small file with nothing
// in it but the wire, so that the hooks that speak (use-items.ts,
// use-photos-events.ts) need know nothing of the covers that listen.

import type {Item} from '@/features/photos/hooks/use-items'

export type CoverChange =
	// Favourited or unfavourited here. `items` are the ones any list holds, as
	// they were before the change: fewer than `ids` when some are in no list.
	| {type: 'favorite'; ids: string[]; favorite: boolean; items: Item[]}
	// On their way to the Trash from here, or back from it
	| {type: 'removed'; ids: string[]; items: Item[]}
	| {type: 'restored'; ids: string[]; items: Item[]}
	// A cover's photograph is not there to be shown (deleted from elsewhere)
	| {type: 'missing'; id: string}
	// The library changed, as far as the server says
	| {type: 'library'}
	// The socket is back after a gap: changes may have gone unheard
	| {type: 'reconnect'}

type Listener = (change: CoverChange) => void
const listeners = new Set<Listener>()

export function notifyCoverChange(change: CoverChange) {
	for (const listener of [...listeners]) listener(change)
}

export function onCoverChange(listener: Listener) {
	listeners.add(listener)
	return () => {
		listeners.delete(listener)
	}
}

// For a card whose cover would not load after its retries: its year is read
// again, and the photo is taken off the card if it is gone
export const reportMissingCover = (id: string) => notifyCoverChange({type: 'missing', id})
