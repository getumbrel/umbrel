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
//
// On iOS, with the keyboard up, a tap on blank space asks for Paste the way a
// tap in an empty text field does. See `requestPaste`.

export type TouchLayer = {
	/** Call when the terminal's size, font or position changes */
	layout(): void
	/** With the keyboard up, holding the terminal must not put it away */
	setKeyboardOpen(open: boolean): void
	/** Call before input that did not come through the field: a held selection would keep new output from showing */
	releaseSelection(): void
	/** iOS only, from a press: asks Safari for the clipboard, which it gives once the person taps its Paste */
	paste(): void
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
// Safari hands over text copied on this site without asking anyone. A paste that comes back sooner than
// a finger could have seen and reached Safari's Paste button was not asked of the person. Safari is not
// instant even then: 70 to 100 ms in the Simulator, over 200 ms the first time after a load. So the mark
// is set well past that. Taken wrongly for unasked, a quick tap on Safari's button only gets ours too.
const UNASKED = 400
// Put on the clipboard with what is copied here. Safari shows a site only the kinds it wrote itself, so
// finding this on a paste says the text is the terminal's own, however long Safari took and whichever
// tab or visit copied it.
const OWN_COPY = 'application/x-umbrel-terminal'
// A touch that begins within this many milliseconds of Safari answering is the one that dismissed its Paste button
const ANSWER = 100
// How long the keyboard may take to arrive once the terminal has focus
const KEYBOARD_RISE = 800
// Our own Paste button sits where Safari puts its one: centered over the finger, this far above it
const OFFER_LIFT = 26
const OFFER_EDGE = 8

export const isIOS =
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
		pasteLabel,
		isLive,
	}: {
		label: string
		/** What the Paste button says, see `offerPaste` */
		pasteLabel: string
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
	// The field had focus when the touch began, with the keyboard down and nothing selected
	let hasStrayFocus = false
	// A touch that began with the keyboard up, until it moves: a tap on blank space asks for Paste
	let keyboardTap: {x: number; y: number; offset: number} | undefined
	// When Safari last came back from being asked for a paste
	let answeredAt = -Infinity
	// When the terminal's own field last took focus, which is what brings the keyboard
	let terminalFocusedAt = -Infinity
	// A touch that is left alone, see `isKeyboardArriving`
	let isLeftAlone = false
	// A paste asked for by that tap, while Safari answers it, see `pasteText`
	let unasked: {x: number; y: number; askedAt: number} | undefined
	let offer: HTMLButtonElement | undefined
	let offerListeners: AbortController | undefined
	// Where in the field a paste is about to write, see `input`
	let pasteAt: {start: number; tail: number} | undefined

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

	let shape = ''
	const layout = () => {
		const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
		if (!screen || !terminal.element) return
		const width = parseFloat(screen.style.width)
		const height = parseFloat(screen.style.height)
		if (!(width > 0 && height > 0)) return
		// The Paste button was placed by where the finger was, and a terminal of another size or shape leaves
		// it over something else. Only then: this is also called when nothing about the terminal has changed.
		const shapeNow = `${terminal.cols} ${terminal.rows} ${width} ${height}`
		if (shapeNow !== shape) dismissOffer()
		shape = shapeNow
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

	// The terminal has just taken focus and the keyboard is still on its way up. A field without a keyboard
	// that takes focus now sends it back down mid-rise, and Safari has been seen to end up with the page
	// laid out for a keyboard that is not there. Until the keyboard is up, or has had the time to be,
	// touches and the paste key leave focus where it is.
	const isKeyboardArriving = () =>
		layer.inputMode === 'none' &&
		document.activeElement === terminal.textarea &&
		performance.now() - terminalFocusedAt < KEYBOARD_RISE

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
	terminal.textarea?.addEventListener('focus', () => (terminalFocusedAt = performance.now()), {
		signal: listeners.signal,
	})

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

	// A word in a terminal is whatever stands between spaces: a path, an address, a hash. A hold on blank
	// space selects nothing.
	const isWord = (index: number) => index >= 0 && index < snapshot.text.length && !/\s/.test(snapshot.text[index])
	const selectWordAt = (offset: number) => {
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
		const tap = keyboardTap
		keyboardTap = undefined
		if (performance.now() - pressedAt > HOLD) return
		if (hasSelection() && rowHeight && columnWidth) {
			const offset = offsetAt(event.clientX, event.clientY)
			if (offset >= layer.selectionStart && offset <= layer.selectionEnd) return
		}
		// The keyboard is up already, so the tap has nothing to raise. On blank space it asks for Paste, as
		// a tap in an empty text field does.
		if (tap && !hasSelection() && !isWord(tap.offset) && isLive()) return requestPaste(tap)
		focusTerminal()
	})

	on('scroll', () => {
		// The terminal moved the field, not a finger
		if (Math.abs(layer.scrollTop - placedScrollTop) < 1) return
		placedScrollTop = -1
		lastScrollAt = performance.now()
		dismissOffer()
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
			keyboardTap = undefined
			isLeftAlone = isIOS && isKeyboardArriving()
			// iOS answers a hold with its selection only while no other field has the keyboard. With the keyboard
			// up the terminal's own field has it, and a hold here would do nothing but put the keyboard away. So
			// this field takes the keyboard for the touch. There iOS reads a hold as moving the caret, and the
			// word under the finger is selected from here instead; a tap on it brings the menu, as anywhere on iOS.
			//
			// iOS can also leave this field with focus and nothing selected, after a hold on blank space for
			// one. It reads the next hold as moving the caret just the same, so that one is answered from here too.
			const focused = document.activeElement
			if (
				isIOS &&
				rowHeight &&
				columnWidth &&
				event.touches.length === 1 &&
				(focused === terminal.textarea || focused === layer) &&
				!hasSelection() &&
				!isLeftAlone
			) {
				if (isStale) sync()
				const {clientX: x, clientY: y} = event.touches[0]
				const offset = offsetAt(x, y)
				layer.setSelectionRange(offset, offset)
				layer.focus({preventScroll: true})
				hold = {x, y}
				hasKeyboard = focused === terminal.textarea || layer.inputMode === 'text'
				hasStrayFocus = !hasKeyboard
				// Only with the keyboard up, where a tap has nothing else to do. And not for the touch that has
				// just put Safari's button away, which reaches the page as it goes: that tap is the answer no.
				const isAnswer = performance.now() - answeredAt < ANSWER
				if (layer.inputMode === 'text' && !isAnswer) keyboardTap = {x, y, offset}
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
				keyboardTap = undefined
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

	const endHold = (event: Event) => {
		// No tap comes of it, so focus stays with the terminal
		if (isLeftAlone && event.cancelable) event.preventDefault()
		isLeftAlone = false
		window.clearTimeout(holdTimer)
		const word = heldWord
		hold = undefined
		heldWord = undefined
		// iOS can leave its caret where the finger lifted; the word is put back
		if (word) heldWordTimer = window.setTimeout(() => layer.setSelectionRange(word.start, word.end))
		// Nothing was selected, so the keyboard goes back to the terminal
		else if (hasKeyboard && !hasSelection()) terminal.focus()
		else if (hasStrayFocus && !hasSelection()) layer.blur()
		hasKeyboard = false
		hasStrayFocus = false
	}
	on('touchend', endHold)
	on('touchcancel', endHold)

	const copy = (event: ClipboardEvent) => {
		event.preventDefault()
		event.clipboardData?.setData('text/plain', selectedText())
		event.clipboardData?.setData(OWN_COPY, '1')
	}
	on('copy', copy)
	// Nothing can be cut from a terminal; Cut copies
	on('cut', copy)
	// Through xterm's own paste path, which handles line endings and bracketed paste. What was pasted is
	// usually run or edited next, so the keyboard comes up for it.
	const pasteText = (text: string, isOwnCopy = false) => {
		// A stray tap must never paste into a live shell. Text that a tap's request brought back without
		// anyone agreeing to it, the terminal's own or any that came too soon, is held, and our own Paste
		// button offered for it instead.
		const tap = unasked
		if (text && tap && (isOwnCopy || performance.now() - tap.askedAt < UNASKED)) return offerPaste(text, tap)
		if (text) terminal.paste(text)
		focusTerminal()
	}

	const dismissOffer = () => {
		offerListeners?.abort()
		offerListeners = undefined
		offer?.remove()
		offer = undefined
	}
	// Stands in for Safari's Paste button where Safari shows none: same place, same look, same single tap.
	// The text is kept only for as long as the button is up.
	const offerPaste = (text: string, at: {x: number; y: number}) => {
		dismissOffer()
		const button = document.createElement('button')
		button.type = 'button'
		button.className = 'umbrel-terminal-paste-offer'
		button.textContent = pasteLabel
		button.tabIndex = -1
		parent.append(button)
		// Kept inside what shows of the terminal: the host can reach above its own frame, see `--terminal-shift`
		const bounds = parent.getBoundingClientRect()
		const room = parent.parentElement?.getBoundingClientRect() ?? bounds
		const width = button.offsetWidth
		const height = button.offsetHeight
		const left = Math.max(room.left + OFFER_EDGE, Math.min(room.right - OFFER_EDGE - width, at.x - width / 2))
		let top = at.y - OFFER_LIFT - height
		// No room over the finger: under it
		if (top < room.top + OFFER_EDGE) top = Math.min(room.bottom - OFFER_EDGE - height, at.y + OFFER_LIFT)
		button.style.left = `${left - bounds.left}px`
		button.style.top = `${top - bounds.top}px`

		offer = button
		offerListeners = new AbortController()
		const {signal} = offerListeners
		// The keyboard stays with the terminal
		button.addEventListener('pointerdown', (event) => event.preventDefault(), {signal})
		button.addEventListener('mousedown', (event) => event.preventDefault(), {signal})
		button.addEventListener(
			'click',
			() => {
				dismissOffer()
				pasteText(text)
			},
			{signal},
		)
		// A touch anywhere else puts it away, as it does Safari's, and is the answer no in the same way
		document.addEventListener(
			'pointerdown',
			(event) => {
				if (event.target === button) return
				dismissOffer()
				answeredAt = performance.now()
			},
			{signal, capture: true},
		)
	}

	// Over plain HTTP a page may not read the clipboard, but Safari answers the paste command, sent from a
	// press into a field that has focus, with its own small Paste button. It waits there until that is
	// tapped, and the text then comes as a `paste` event, as from the menu. Text the page copied itself
	// comes at once: asked for by a key, it is pasted; asked for by a tap on the terminal, at `tap`, it is
	// offered first. The field keeps its `inputMode`, so the keyboard stays as it is until then.
	const requestPaste = (tap?: {x: number; y: number}) => {
		dismissOffer()
		if (isIOS && isKeyboardArriving()) return
		const previous = document.activeElement
		if (hasSelection()) layer.setSelectionRange(layer.selectionEnd, layer.selectionEnd)
		layer.focus({preventScroll: true})
		unasked = tap && {...tap, askedAt: performance.now()}
		try {
			document.execCommand('paste')
		} finally {
			unasked = undefined
			answeredAt = performance.now()
		}
		// A paste that brought text has moved focus to the terminal by now
		if (document.activeElement !== layer) return
		// Dismissed, offered, or nothing on the clipboard that is text: focus goes back, and with it the
		// keyboard as it was. This field left focused would take a hold as moving its caret, not as selecting.
		// A tap began with the keyboard up, which is the terminal's; by its `click` iOS has moved focus off
		// both fields, and going back there would put the keyboard away.
		if (tap && isLive()) {
			terminal.focus()
		} else if (previous instanceof HTMLElement && previous !== document.body && previous !== layer) {
			previous.focus({preventScroll: true})
		} else if (layer.inputMode === 'text' && isLive()) {
			// The keyboard was up, with this field holding it for a selection
			terminal.focus()
		} else {
			layer.blur()
		}
	}
	// Safari has been seen to fire a paste whose text it withholds from the page. Left to go ahead, the paste
	// writes the text into the field, over the selection if there is one. Where that is gets noted before it
	// happens, so `input` can read back exactly what was written.
	const notePaste = () => {
		pasteAt = {start: layer.selectionStart, tail: layer.value.length - layer.selectionEnd}
	}
	on('paste', (event) => {
		const text = event.clipboardData?.getData('text/plain')
		if (!text) return notePaste()
		event.preventDefault()
		pasteText(text, event.clipboardData?.types.includes(OWN_COPY))
	})

	// Typing meant for the shell can land here after a hold moved focus. It is passed on.
	on('beforeinput', (event) => {
		if (event.inputType === 'insertFromPaste') return notePaste()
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
		if (inputType === 'insertFromPaste') {
			// What the paste wrote into the field: all that now stands between what was before it and after it
			const text = pasteAt ? layer.value.slice(pasteAt.start, layer.value.length - pasteAt.tail) : ''
			pasteAt = undefined
			restore()
			return pasteText(text)
		}
		restore()
		// An `input` event that some other script made carries no type
		if (data && inputType?.startsWith('insert')) terminal.input(data)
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
		// Typing answers the offer with a no. Not what the terminal says of its own accord: a program that asked
		// to hear of focus is told as the offer goes up, when focus comes back from asking for the paste.
		terminal.onData((data) => {
			if (data !== '\x1b[I' && data !== '\x1b[O') dismissOffer()
		}),
	]

	layout()

	return {
		layout,
		setKeyboardOpen(open) {
			// `none` keeps a hold from raising the keyboard; with the keyboard up, the field keeps it up
			layer.inputMode = open ? 'text' : 'none'
			if (!open) dismissOffer()
		},
		releaseSelection() {
			if (hasSelection()) layer.setSelectionRange(layer.selectionEnd, layer.selectionEnd)
		},
		paste() {
			requestPaste()
		},
		dispose() {
			window.clearTimeout(syncTimer)
			window.clearTimeout(holdTimer)
			window.clearTimeout(heldWordTimer)
			window.clearTimeout(restTimer)
			dismissOffer()
			listeners.abort()
			for (const subscription of subscriptions) subscription.dispose()
			layer.remove()
		},
	}
}
