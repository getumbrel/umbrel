import {useLayoutEffect, useRef, useState} from 'react'

// Something that keeps its place on screen while what is around it is taken
// down and put up again. A timeline is a new grid for every filter, with a
// spinner between the two, and whatever a grid carries at its top would be
// made anew with each: its pictures fading in again, whatever in it was
// part-way through a move starting over, its own scroll back at the start.
//
// So it is drawn once, into an element of its own (the host, with
// createPortal), and each grid, spinner or empty screen only says where that
// element goes (a slot). React never unmounts what is in it; the element is
// moved from one slot to the next within a commit, before anything is
// painted. What a move does cost an element, its scroll offsets and the
// focus, is put back.
export function useStableHost() {
	const [host] = useState(() => {
		const element = document.createElement('div')
		element.className = 'h-full'
		return element
	})
	return host
}

type Kept = {scrolled: [Element, number][]; focused?: HTMLElement}
const kept = new WeakMap<HTMLElement, Kept>()

export function HostSlot({host, className}: {host: HTMLElement; className?: string}) {
	const slot = useRef<HTMLDivElement>(null)
	useLayoutEffect(() => {
		const parent = slot.current
		if (!parent) return
		parent.appendChild(host)
		const was = kept.get(host)
		kept.delete(host)
		for (const [element, left] of was?.scrolled ?? []) element.scrollLeft = left
		if (was?.focused?.isConnected) was.focused.focus({preventScroll: true})
		return () => {
			// Still in the page here (a slot is taken down before it is taken out), so both can be read
			const focused = document.activeElement
			kept.set(host, {
				scrolled: [...host.querySelectorAll('[data-keep-scroll]')].map((element) => [element, element.scrollLeft]),
				focused: focused instanceof HTMLElement && host.contains(focused) ? focused : undefined,
			})
			if (host.parentNode === parent) parent.removeChild(host)
		}
	}, [host])
	return <div ref={slot} className={className} />
}
