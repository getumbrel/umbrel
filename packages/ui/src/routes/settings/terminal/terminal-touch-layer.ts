import type {Terminal} from '@xterm/xterm'

import {snapshotBuffer, snapshotSlice, type BufferSnapshot} from './terminal-buffer'
import {keySequence, type TerminalKey} from './terminal-keys'

// xterm draws its text itself and takes input through a hidden field, so on a
// touch screen there is nothing for a finger to hold: no selection handles, no
// Copy, no Paste. A custom menu could not fix that either, because umbrelOS is
// usually reached over plain HTTP, where a page may not read the clipboard.
//
// So the terminal's text is set a second time, unseen, in a real text field
// laid over the terminal row for row. Holding a word there selects it with the
// system's own handles and brings up the system's own menu, whose Copy and
// Paste need no permission. The field holds the whole scrollback and is the
// thing that scrolls under a finger, with the platform's own momentum; the
// terminal follows it line by line.
//
// The field is never really edited. Whatever is typed, pasted or cut in it is
// passed to the terminal and its text put back.

export type TouchLayer = {
	/** Call when the terminal's size, font or position changes */
	layout(): void
	/** With the keyboard up, holding the terminal must not put it away */
	setKeyboardOpen(open: boolean): void
	/** Call before input that did not come through the field: a held selection would keep new output from showing */
	releaseSelection(): void
	dispose(): void
}

// Output that keeps coming is laid out again once it pauses
const SYNC_DELAY = 200
// A scroll counts as over this long after its last movement
const SCROLL_REST = 150
// A press this long is a hold, which the system answers with its selection and its menu
const HOLD = 400
// How far a finger may drift and still be holding
const HOLD_SLOP = 10

const isIOS =
	/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1)

const KEYS: Record<string, TerminalKey> = {
	Escape: 'esc',
	Tab: 'tab',
	ArrowUp: 'up',
	ArrowDown: 'down',
	ArrowLeft: 'left',
	ArrowRight: 'right',
}

export function createTouchLayer(
	terminal: Terminal,
	parent: HTMLElement,
	{
		label,
		isLive,
	}: {
		label: string
		/** Whether the session takes input. Once it does not, a tap no longer raises the keyboard. */
		isLive: () => boolean
	},
): TouchLayer {
	const layer = document.createElement('textarea')
	layer.className = 'umbrel-terminal-touch-layer'
	layer.setAttribute('aria-label', label)
	layer.setAttribute('autocapitalize', 'off')
	layer.setAttribute('autocorrect', 'off')
	layer.setAttribute('autocomplete', 'off')
	layer.setAttribute('wrap', 'off')
	layer.spellcheck = false
	layer.tabIndex = -1
	layer.inputMode = 'none'
	parent.append(layer)

	let snapshot: BufferSnapshot = {text: '', rowStarts: [0], wrapped: [false]}
	let rowHeight = 0
	let columnWidth = 0
	let isStale = true
	let isTouching = false
	let pressedAt = 0
	let lastScrollAt = 0
	let restTimer: number | undefined
	// Where the field was last scrolled to from here, to tell that scroll from a finger's
	let placedScrollTop = -1
	let syncTimer: number | undefined
	// A swipe in a full-screen program, which has no scrollback, becomes arrow keys
	let swipe: {y: number; carried: number} | undefined
	// A hold that is answered from here, see `touchstart`
	let hold: {x: number; y: number} | undefined
	let holdTimer: number | undefined
	let heldWord: {start: number; end: number} | undefined
	let heldWordTimer: number | undefined
	let hasKeyboard = false

	const hasSelection = () => layer.selectionStart !== layer.selectionEnd
	const isScrolling = () => performance.now() - lastScrollAt < SCROLL_REST
	const isFullScreen = () => terminal.buffer.active.type === 'alternate'
	const topRow = () => (rowHeight ? Math.round(layer.scrollTop / rowHeight) : 0)

	const scrollToRow = (row: number) => {
		layer.scrollTop = row * rowHeight
		placedScrollTop = layer.scrollTop
	}

	// Sets the field's text to the terminal's and scrolls it to where the terminal is
	const sync = () => {
		window.clearTimeout(syncTimer)
		const next = snapshotBuffer(terminal.buffer.active)
		if (next.text !== layer.value) layer.value = next.text
		snapshot = next
		isStale = false
		scrollToRow(terminal.buffer.active.viewportY)
	}
	// Not while a finger is down, a selection is held or a scroll is coasting: all three would be cut short
	const syncWhenIdle = () => {
		window.clearTimeout(syncTimer)
		syncTimer = window.setTimeout(() => {
			if (isTouching || hasSelection() || isScrolling()) return syncWhenIdle()
			sync()
		}, SYNC_DELAY)
	}

	const layout = () => {
		const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
		if (!screen || !terminal.element) return
		const width = parseFloat(screen.style.width)
		const height = parseFloat(screen.style.height)
		if (!(width > 0 && height > 0)) return
		rowHeight = height / terminal.rows
		columnWidth = width / terminal.cols
		const style = getComputedStyle(terminal.element)
		layer.style.left = style.paddingLeft
		layer.style.top = style.paddingTop
		layer.style.width = `${width}px`
		layer.style.height = `${height}px`
		layer.style.fontFamily = terminal.options.fontFamily ?? 'monospace'
		layer.style.fontSize = `${terminal.options.fontSize}px`
		layer.style.lineHeight = `${rowHeight}px`
		sync()
	}

	const focusTerminal = () => {
		if (hasSelection()) layer.setSelectionRange(layer.selectionEnd, layer.selectionEnd)
		if (isLive()) terminal.focus()
	}

	// The field's text back as it was, after something got past `beforeinput`
	const restore = () => {
		const scrollTop = layer.scrollTop
		layer.value = snapshot.text
		layer.scrollTop = scrollTop
		placedScrollTop = layer.scrollTop
	}

	const selectedText = () => snapshotSlice(snapshot, layer.selectionStart, layer.selectionEnd)

	const listeners = new AbortController()
	const on = <K extends keyof HTMLElementEventMap>(
		type: K,
		listener: (event: HTMLElementEventMap[K]) => void,
		options?: AddEventListenerOptions,
	) => layer.addEventListener(type, listener, {signal: listeners.signal, ...options})

	on('pointerdown', () => {
		isTouching = true
		pressedAt = performance.now()
		// Before the hold is recognized, so the word under the finger is the word on screen
		if (isStale && !hasSelection()) sync()
	})
	const endTouch = () => {
		isTouching = false
	}
	on('pointerup', endTouch)
	on('pointercancel', endTouch)

	// Where in the field's text a point on the screen falls
	const offsetAt = (x: number, y: number) => {
		// Not laid out yet: there are no rows to fall on
		if (!rowHeight || !columnWidth) return 0
		const bounds = layer.getBoundingClientRect()
		const last = snapshot.rowStarts.length - 1
		const row = Math.min(last, Math.max(0, Math.floor((y - bounds.top + layer.scrollTop) / rowHeight)))
		const rowEnd = row < last ? snapshot.rowStarts[row + 1] - 1 : snapshot.text.length
		const column = Math.max(0, Math.floor((x - bounds.left) / columnWidth))
		return Math.min(rowEnd, snapshot.rowStarts[row] + column)
	}

	// A word in a terminal is whatever stands between spaces: a path, an address, a hash
	const selectWordAt = (offset: number) => {
		const text = snapshot.text
		const isWord = (index: number) => index >= 0 && index < text.length && !/\s/.test(text[index])
		if (!isWord(offset)) return
		let start = offset
		let end = offset + 1
		while (isWord(start - 1)) start--
		while (isWord(end)) end++
		heldWord = {start, end}
		layer.setSelectionRange(start, end)
	}

	// A tap is for the terminal: it takes focus, and the keyboard comes up. A hold is left to the system, as
	// is a tap on the selection, which is how its menu is asked for.
	on('click', (event) => {
		if (performance.now() - pressedAt > HOLD) return
		if (hasSelection() && rowHeight && columnWidth) {
			const offset = offsetAt(event.clientX, event.clientY)
			if (offset >= layer.selectionStart && offset <= layer.selectionEnd) return
		}
		focusTerminal()
	})

	on('scroll', () => {
		// The terminal moved the field, not a finger
		if (Math.abs(layer.scrollTop - placedScrollTop) < 1) return
		placedScrollTop = -1
		lastScrollAt = performance.now()
		if (isFullScreen()) return
		const row = topRow()
		if (row !== terminal.buffer.active.viewportY) terminal.scrollToLine(row)
		// The terminal moves a whole row at a time. Once the scroll rests, the field settles on the same row,
		// so a selection made next is drawn on its text.
		window.clearTimeout(restTimer)
		restTimer = window.setTimeout(function settle() {
			if (isTouching) restTimer = window.setTimeout(settle, SCROLL_REST)
			else if (!hasSelection()) scrollToRow(topRow())
		}, SCROLL_REST)
	})

	on(
		'touchstart',
		(event) => {
			// iOS answers a hold with its selection only while no other field has the keyboard. With the keyboard
			// up the terminal's own field has it, and a hold here would do nothing but put the keyboard away. So
			// this field takes the keyboard for the touch. There iOS reads a hold as moving the caret, and the
			// word under the finger is selected from here instead; a tap on it brings the menu, as anywhere on iOS.
			if (
				isIOS &&
				rowHeight &&
				columnWidth &&
				event.touches.length === 1 &&
				document.activeElement === terminal.textarea &&
				!hasSelection()
			) {
				if (isStale) sync()
				const {clientX: x, clientY: y} = event.touches[0]
				const offset = offsetAt(x, y)
				layer.setSelectionRange(offset, offset)
				layer.focus({preventScroll: true})
				hold = {x, y}
				hasKeyboard = true
				window.clearTimeout(holdTimer)
				holdTimer = window.setTimeout(() => {
					if (hold && isTouching) selectWordAt(offset)
				}, HOLD)
			}
			swipe = isFullScreen() && event.touches.length === 1 ? {y: event.touches[0].clientY, carried: 0} : undefined
		},
		{passive: true},
	)
	on(
		'touchmove',
		(event) => {
			// A finger that moves is scrolling, not holding
			if (hold && Math.hypot(event.touches[0].clientX - hold.x, event.touches[0].clientY - hold.y) > HOLD_SLOP) {
				hold = undefined
				window.clearTimeout(holdTimer)
			}
			if (!swipe || !rowHeight || hasSelection()) return
			const y = event.touches[0].clientY
			swipe.carried += swipe.y - y
			swipe.y = y
			const rows = Math.trunc(swipe.carried / rowHeight)
			if (!rows) return
			swipe.carried -= rows * rowHeight
			const key = keySequence(rows > 0 ? 'down' : 'up', {
				applicationCursor: terminal.modes.applicationCursorKeysMode,
			})
			terminal.input(key.repeat(Math.abs(rows)))
		},
		{passive: true},
	)

	const endHold = () => {
		window.clearTimeout(holdTimer)
		const word = heldWord
		hold = undefined
		heldWord = undefined
		// iOS can leave its caret where the finger lifted; the word is put back
		if (word) heldWordTimer = window.setTimeout(() => layer.setSelectionRange(word.start, word.end))
		// Nothing was selected, so the keyboard goes back to the terminal
		else if (hasKeyboard && !hasSelection()) terminal.focus()
		hasKeyboard = false
	}
	on('touchend', endHold)
	on('touchcancel', endHold)

	on('copy', (event) => {
		event.preventDefault()
		event.clipboardData?.setData('text/plain', selectedText())
	})
	// Nothing can be cut from a terminal; Cut copies
	on('cut', (event) => {
		event.preventDefault()
		event.clipboardData?.setData('text/plain', selectedText())
	})
	on('paste', (event) => {
		event.preventDefault()
		const text = event.clipboardData?.getData('text/plain')
		// Through xterm's own paste path, which handles line endings and bracketed paste
		if (text) terminal.paste(text)
		// What was pasted is usually run or edited next, so the keyboard comes up for it
		focusTerminal()
	})

	// Typing meant for the shell can land here after a hold moved focus. It is passed on.
	on('beforeinput', (event) => {
		if (!event.cancelable) return
		event.preventDefault()
		const {inputType, data} = event
		if (inputType === 'insertText' && data) terminal.input(data)
		else if (inputType === 'insertLineBreak' || inputType === 'insertParagraph') terminal.input('\r')
		else if (inputType === 'deleteContentBackward') terminal.input('\x7f')
		else return
		focusTerminal()
	})
	// A keyboard that composes words cannot be stopped beforehand: what it wrote is undone here
	on('input', (event) => {
		const {data, inputType} = event as InputEvent
		restore()
		// An `input` event that some other script made carries no type
		if (data && inputType?.startsWith('insert') && inputType !== 'insertFromPaste') terminal.input(data)
		focusTerminal()
	})
	on('keydown', (event) => {
		const key = KEYS[event.key]
		if (!key || event.metaKey) return
		event.preventDefault()
		// Radix would close the dialog on Escape
		event.stopPropagation()
		terminal.input(keySequence(key, {applicationCursor: terminal.modes.applicationCursorKeysMode, ctrl: event.ctrlKey}))
		focusTerminal()
	})

	const subscriptions = [
		terminal.onWriteParsed(() => {
			isStale = true
			syncWhenIdle()
		}),
		terminal.onScroll((row) => {
			// While a selection is held the field decides where the terminal is, so the highlight stays on its text
			if (hasSelection() || isTouching || isScrolling()) {
				if (!isFullScreen() && row !== topRow()) terminal.scrollToLine(topRow())
				return
			}
			// A field that is behind the terminal is put right, text and place, when it is next laid out
			if (!isStale && row !== topRow()) scrollToRow(row)
		}),
		terminal.buffer.onBufferChange(() => sync()),
	]

	layout()

	return {
		layout,
		setKeyboardOpen(open) {
			// `none` keeps a hold from raising the keyboard; with the keyboard up, the field keeps it up
			layer.inputMode = open ? 'text' : 'none'
		},
		releaseSelection() {
			if (hasSelection()) layer.setSelectionRange(layer.selectionEnd, layer.selectionEnd)
		},
		dispose() {
			window.clearTimeout(syncTimer)
			window.clearTimeout(holdTimer)
			window.clearTimeout(heldWordTimer)
			window.clearTimeout(restTimer)
			listeners.abort()
			for (const subscription of subscriptions) subscription.dispose()
			layer.remove()
		},
	}
}
