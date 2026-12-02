import type {WindowId} from './sections'

// Bookkeeping shared by the router sync (which acts in the input's own task)
// and the host (which renders a frame later), kept apart from both so neither
// pulls the other in.

/** Each window's content element in the sheet, while it is mounted */
const elements = new Map<WindowId, HTMLElement>()

export function setSlotElement(id: WindowId, element: HTMLElement | null) {
	if (element) elements.set(id, element)
	else elements.delete(id)
}

export function slotElementFor(id: WindowId | null) {
	return id ? (elements.get(id) ?? null) : null
}

// When the window in front last changed, and whether by a switch, so content
// that commits later than that (a cold window) fades in rather than cuts in
let frontChangedAt = 0
let switching = false

export function noteFrontChange({switching: isSwitch}: {switching: boolean}) {
	frontChangedAt = performance.now()
	switching = isSwitch
}

export function frontChange() {
	return {at: frontChangedAt, switching}
}

// A switch starts the outgoing window's fade in the input's own task; the host
// brings the incoming one in once it is up, and lets the outgoing one go once
// its fade has played
const fadesOut = new Map<WindowId, Promise<void>>()

export function noteFadeOut(id: WindowId, fade: Promise<void>) {
	fadesOut.set(id, fade)
	void fade.finally(() => {
		if (fadesOut.get(id) === fade) fadesOut.delete(id)
	})
}

export function fadeOutOf(id: WindowId) {
	return fadesOut.get(id)
}

// A switch to a warm window brings it in from the input's own task as well
const fadesIn = new Map<WindowId, Promise<void>>()

export function noteFadeIn(id: WindowId, fade: Promise<void>) {
	fadesIn.set(id, fade)
	void fade.finally(() => {
		if (fadesIn.get(id) === fade) fadesIn.delete(id)
	})
}

export function fadeInOf(id: WindowId) {
	return fadesIn.get(id)
}
