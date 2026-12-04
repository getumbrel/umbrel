import {useEffect, useLayoutEffect, useRef, useState} from 'react'
import {useNavigate} from 'react-router-dom'

import {trayPresentation} from './tray-presentation'
import {WidgetSelector} from './widget-selector'

// The longest the stand-in for a departed tray may stay, should its exit never land
const STAND_IN_LIMIT_MS = 1500

export default function EditWidgetsPage() {
	const [open, setOpen] = useState(true)
	const navigate = useNavigate()
	// Gone once the route has: a navigation elsewhere mid-close (a dock icon, a
	// shortcut) wins over the close's own trip Home
	const mounted = useRef(true)
	useEffect(() => {
		mounted.current = true
		return () => {
			mounted.current = false
		}
	}, [])

	// Up as soon as the page is, and Home leaves under it on the same spring
	useEffect(() => {
		void trayPresentation.open()
	}, [])

	// Left some other way than closing (Back, a dock icon, a shortcut): the route
	// takes the editor with it in one frame. A still copy of it takes its place
	// for the tray's own exit, so it leaves the way it would have closed: over
	// Home coming back, or over a window rising in its place, which has Home by
	// then and keeps it covered. The copy is plain DOM of our own, inert, and is
	// removed once the exit lands (or after a limit, whatever happens to it).
	useLayoutEffect(() => {
		return () => {
			const {surface, accessory} = trayPresentation.elements()
			if (!surface?.isConnected) return
			const ownsHome = trayPresentation.ownsHome()
			const surfaceCopy = stillCopy(surface)
			const accessoryCopy = accessory?.isConnected ? stillCopy(accessory) : null
			// After React's commit: a development double effect leaves the editor in place
			queueMicrotask(() => {
				if (surface.isConnected) return
				const copies = [surfaceCopy, accessoryCopy].filter((copy): copy is HTMLElement => copy !== null)
				for (const copy of copies) document.body.append(copy)
				trayPresentation.registerSurface(surfaceCopy)
				trayPresentation.registerAccessory(accessoryCopy)
				let removed = false
				const remove = () => {
					if (removed) return
					removed = true
					clearTimeout(limit)
					for (const copy of copies) copy.remove()
					if (trayPresentation.elements().surface === surfaceCopy) trayPresentation.registerSurface(null)
					if (trayPresentation.elements().accessory === accessoryCopy) trayPresentation.registerAccessory(null)
				}
				const limit = setTimeout(remove, STAND_IN_LIMIT_MS)
				void trayPresentation.close({home: ownsHome}).then(remove, remove)
			})
		}
	}, [])

	const onOpenChange = (nextOpen: boolean) => {
		setOpen(nextOpen)
		if (nextOpen) return
		// Home once the tray has gone down; a change of mind in between keeps it here
		void trayPresentation.close().then((result) => {
			if (result === 'finished' && mounted.current) navigate('/')
		})
	}

	return <WidgetSelector open={open} onOpenChange={onOpenChange} />
}

/**
 * A copy of `element` that looks the same where it stands, owned by no one:
 * fixed at its place on screen, inert, and with each canvas (the widgets' glass)
 * carrying the picture it shows
 */
function stillCopy(element: HTMLElement) {
	const rect = element.getBoundingClientRect()
	const copy = element.cloneNode(true) as HTMLElement
	const canvases = element.querySelectorAll('canvas')
	copy.querySelectorAll('canvas').forEach((canvasCopy, i) => {
		const source = canvases[i]
		if (!source || source.width === 0 || source.height === 0) return
		canvasCopy.width = source.width
		canvasCopy.height = source.height
		try {
			canvasCopy.getContext('2d')?.drawImage(source, 0, 0)
		} catch {
			// A canvas that can't be read stays empty for the moment the copy lasts
		}
	})
	copy.inert = true
	copy.removeAttribute('id')
	copy.querySelectorAll('[id]').forEach((node) => node.removeAttribute('id'))
	Object.assign(copy.style, {
		position: 'fixed',
		left: `${rect.left}px`,
		top: `${rect.top}px`,
		width: `${rect.width}px`,
		height: `${rect.height}px`,
		right: 'auto',
		bottom: 'auto',
		margin: '0',
		pointerEvents: 'none',
		zIndex: getComputedStyle(element).zIndex === 'auto' ? '30' : getComputedStyle(element).zIndex,
	})
	return copy
}
