import {Terminal, type ITheme} from '@xterm/xterm'
import {useEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {useMeasure, useMedia} from 'react-use'

import {Button} from '@/components/ui/button'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {useLargerText} from '@/hooks/use-accessibility'
import {useIsMobile, useIsSmallMobile} from '@/hooks/use-is-mobile'
import {cn} from '@/lib/utils'
import {trpcClient} from '@/trpc/trpc'
import {IS_IPHONE_BROWSER} from '@/utils/misc'

import {createBannerFilter} from './terminal-banner'
import {createAuthenticatedTerminalSocket, encodeResize, parseServerMessage} from './terminal-connection'
import {TerminalKeyBar} from './terminal-key-bar'
import {controlCharacter, keySequence, type TerminalKey} from './terminal-keys'
import {createTouchLayer, isIOS, type TouchLayer} from './terminal-touch-layer'

import '@xterm/xterm/css/xterm.css'
import './terminal.css'

// TODO: link this to the theme
const FONT_FAMILY = 'SF Mono, SFMono-Regular, ui-monospace, DejaVu Sans Mono, Menlo, Consolas, monospace'
const LINE_HEIGHT = 1.15
const SCROLLBACK = 5000
// How long a narrow terminal waits for the rest of the banner before showing what it has
const BANNER_WAIT = 1000
// A resize that is still under way, such as the keyboard sliding up, is fitted once it settles
const FIT_SETTLE = 80

// Colors that read on the panel's translucent black
const THEME: ITheme = {
	background: 'rgba(0, 0, 0, 0)',
	foreground: '#e4e6ea',
	cursor: '#ffffff',
	cursorAccent: '#101114',
	selectionBackground: 'rgba(255, 255, 255, 0.24)',
	selectionInactiveBackground: 'rgba(255, 255, 255, 0.14)',
	black: '#33363c',
	red: '#ff6b6b',
	green: '#5fd38d',
	yellow: '#f2c55c',
	blue: '#6ea8fe',
	magenta: '#c58af9',
	cyan: '#5ccfe6',
	white: '#d4d7dd',
	brightBlack: '#757b86',
	brightRed: '#ff8f8f',
	brightGreen: '#84e3ab',
	brightYellow: '#ffd97a',
	brightBlue: '#93bdff',
	brightMagenta: '#d7adff',
	brightCyan: '#86e0f0',
	brightWhite: '#ffffff',
}

type Status =
	| 'connecting'
	| 'open'
	// The shell exited
	| 'ended'
	// The connection dropped, or was never made
	| 'failed'

const isMac = /Mac|iPhone|iPad/.test(navigator.platform)

/** The size of one character cell, read from the size xterm gave its own screen */
function cellSize(terminal: Terminal) {
	const screen = terminal.element?.querySelector<HTMLElement>('.xterm-screen')
	const width = parseFloat(screen?.style.width ?? '') / terminal.cols
	const height = parseFloat(screen?.style.height ?? '') / terminal.rows
	return width > 0 && height > 0 ? {width, height} : undefined
}

// With the keyboard up, a terminal left less room than this takes the window's title bar as well
const CRAMPED = 150

// From iOS 26, Safari on an iPhone held upright floats its address bar over the foot of the page while the
// keyboard is up, and takes every touch in a band this tall above what it reports as visible, more than the
// bar is seen to cover. A key pressed there never reaches the page, and the keyboard closes. The terminal
// ends above it. Safari says nothing of the band, in the visual viewport or the safe area, so it is known
// by the browser's name. Other browsers on an iPhone, and the Umbrel app, have no such bar.
const BROWSER_BAR = 28
const hasFloatingBrowserBar =
	IS_IPHONE_BROWSER &&
	!/CriOS|FxiOS|EdgiOS|OPiOS/.test(navigator.userAgent) &&
	Number(/Version\/(\d+)/.exec(navigator.userAgent)?.[1]) >= 26

/**
 * The room the on-screen keyboard leaves `ref`: how far `ref` reaches under the keyboard, and under the bar a
 * browser floats above it, and how far up it should move to have room to work in. The keyboard leaves the
 * page its full height and shrinks only what is seen of it, the visual viewport.
 */
function useKeyboardRoom(ref: React.RefObject<HTMLElement | null>) {
	const [room, setRoom] = useState({overlap: 0, lift: 0})
	useEffect(() => {
		const viewport = window.visualViewport
		// Only a touch screen has a keyboard that comes up on it. Asked of the screen and not of the pointer,
		// so a tablet with a mouse attached still makes room for its keyboard.
		if (!viewport || navigator.maxTouchPoints === 0) return
		const restingScrollY = window.scrollY
		let timers: number[] = []
		// iOS slides the whole page up to bring a focused field above the keyboard, and can leave it there once
		// the keyboard is gone. The terminal makes its own room, so the page goes back where it was.
		const putPageBack = () => {
			if (viewport.scale !== 1) return
			if (viewport.offsetTop > 0.5 || Math.abs(window.scrollY - restingScrollY) > 0.5) {
				window.scrollTo(window.scrollX, restingScrollY)
			}
		}
		const set = (overlap: number, lift: number) =>
			setRoom((room) => (room.overlap === overlap && room.lift === lift ? room : {overlap, lift}))
		const update = () => {
			const element = ref.current
			if (!element) return
			// A pinch zoom shrinks the visual viewport too; only the keyboard counts
			if (viewport.scale !== 1) return set(0, 0)
			// Measured as if the page had not moved, which `putPageBack` sees to
			const bounds = element.getBoundingClientRect()
			const underKeyboard = Math.max(0, Math.round(bounds.bottom - viewport.height))
			// On its side Safari shows no bar there
			const isUpright = window.matchMedia('(orientation: portrait)').matches
			const bar = hasFloatingBrowserBar && underKeyboard > 0 && isUpright ? BROWSER_BAR : 0
			const overlap = underKeyboard + bar
			// On a phone held sideways the keyboard leaves a strip, most of it under the window's title bar. The
			// terminal moves up over the bar for as long as the keyboard is there.
			const top = bounds.top - (parseFloat(element.style.marginTop) || 0)
			const windowTop = element.closest('[role="dialog"]')?.getBoundingClientRect().top ?? top
			const isCramped = overlap > 0 && viewport.height - bar - top < CRAMPED
			set(overlap, isCramped ? Math.max(0, Math.round(top - windowTop)) : 0)
			putPageBack()
			// iOS can move the page again once its keyboard has finished arriving, and says nothing when it does
			for (const timer of timers) window.clearTimeout(timer)
			timers = [120, 320, 640].map((delay) => window.setTimeout(putPageBack, delay))
		}
		update()
		viewport.addEventListener('resize', update)
		viewport.addEventListener('scroll', update)
		window.addEventListener('scroll', putPageBack)
		// The window can settle after the viewport has reported its size, as it does when a phone is turned
		const frame = new ResizeObserver(update)
		if (ref.current) frame.observe(ref.current)
		return () => {
			frame.disconnect()
			for (const timer of timers) window.clearTimeout(timer)
			viewport.removeEventListener('resize', update)
			viewport.removeEventListener('scroll', update)
			window.removeEventListener('scroll', putPageBack)
		}
	}, [ref])
	return room
}

export function XTermTerminal({appId}: {appId?: string}) {
	const {t} = useTranslation()
	const isMobile = useIsMobile()
	const isTouchDevice = useIsTouchDevice()
	const isTouchDeviceRef = useRef(isTouchDevice)
	isTouchDeviceRef.current = isTouchDevice
	// On a phone every column and row counts, upright or on its side: the terminal runs to the window's edges
	const isSmallMobile = useIsSmallMobile()
	const isShort = useMedia('(max-height: 500px)')
	const isEdgeToEdge = isSmallMobile || (isTouchDevice && isShort)
	const fontSize = (isMobile ? 12 : 13) + useLargerText()

	const frameRef = useRef<HTMLDivElement>(null)
	const hostRef = useRef<HTMLDivElement>(null)
	const terminalRef = useRef<Terminal | null>(null)
	const touchLayerRef = useRef<TouchLayer | null>(null)
	// Whether the server resizes the shell when asked. Until it says so, the terminal keeps the size it connected with.
	const canResizeRef = useRef(false)
	// Whether a shell has been started for the terminal, at the terminal's size
	const isAttachedRef = useRef(false)
	const statusRef = useRef<Status>('connecting')
	// The key bar's Ctrl applies to the next character, whichever keyboard types it
	const ctrlRef = useRef(false)

	const [areaRef, area] = useMeasure<HTMLDivElement>()
	const areaSizeRef = useRef({width: 0, height: 0})
	areaSizeRef.current = {width: area.width, height: area.height}
	const paddingRef = useRef({x: 0, y: 0})
	// Whether the terminal is taller than its room, which it rarely is: see `followCursor`
	const isOverflowingRef = useRef(false)

	const [status, setStatusState] = useState<Status>('connecting')
	const [attempt, setAttempt] = useState(0)
	const [ctrlArmed, setCtrlArmed] = useState(false)
	const {overlap: keyboardOverlap, lift} = useKeyboardRoom(frameRef)
	// Lifted over the title bar there may be room for a single row of text: the margins give way to it
	const isLifted = lift > 0
	const padding = isLifted ? {x: 10, y: 4} : isEdgeToEdge ? {x: 10, y: 8} : {x: 14, y: 12}
	paddingRef.current = padding

	const setStatus = (next: Status) => {
		statusRef.current = next
		setStatusState(next)
	}
	// A phone's keyboard composes a word in the terminal's input field and goes on doing so until the field
	// is emptied, which xterm does on Enter. A key from the bar, or a letter turned into a control character,
	// ends the word as well: left in place, the keyboard would carry it into whatever is typed next.
	const endKeyboardWord = () => {
		const field = terminalRef.current?.textarea
		if (field?.value) field.value = ''
	}
	const setCtrl = (armed: boolean) => {
		ctrlRef.current = armed
		setCtrlArmed(armed)
	}

	// When the terminal is taller than the room it has (the keyboard came up and the shell cannot be
	// resized, or the notice below took a row), it moves up just far enough to keep the cursor in view,
	// and what follows the cursor with it.
	// It moves by whole rows, and the rows that left are clipped, so no part of one shows above the first.
	const followCursor = () => {
		const terminal = terminalRef.current
		const host = hostRef.current
		const cell = terminal && cellSize(terminal)
		if (!terminal || !host || !cell) return
		const chrome = paddingRef.current.y * 2
		const room = areaSizeRef.current.height
		const overflow = cell.height * terminal.rows + chrome - room
		isOverflowingRef.current = overflow > 0.5
		// It fits and is where it belongs: nothing to do
		if (!isOverflowingRef.current && !host.style.transform) return
		// What is typed can run on below the cursor's row, as a long command does once the cursor moves back
		// into it. Those rows are kept in view too, as far as the cursor's own row allows.
		const buffer = terminal.buffer.active
		let lastRow = terminal.rows - 1
		while (lastRow > buffer.cursorY && !buffer.getLine(buffer.viewportY + lastRow)?.translateToString(true)) lastRow--
		const roomInRows = Math.max(1, Math.floor((room - chrome) / cell.height))
		lastRow = Math.min(lastRow, buffer.cursorY + roomInRows - 1)
		const bottom = (lastRow + 1) * cell.height + chrome
		const shift = isOverflowingRef.current ? Math.min(overflow, Math.max(0, bottom - room)) : 0
		const offset = Math.ceil((shift - 0.5) / cell.height) * cell.height
		host.style.transform = offset > 0 ? `translateY(${-offset}px)` : ''
		host.style.setProperty('--terminal-shift', `${offset}px`)
		// The terminal overflows its host downward, which a clip would cut off too: hence the far bottom edge
		host.style.clipPath = offset > 0 ? `inset(${offset + paddingRef.current.y}px 0 -200vh 0)` : ''
	}

	// Gives the terminal as many columns and rows as its room holds
	const fit = () => {
		const terminal = terminalRef.current
		const cell = terminal && cellSize(terminal)
		const {width, height} = areaSizeRef.current
		if (!terminal || !cell || width === 0 || height === 0) return
		// Once a shell is attached, its size can only change if the server passes the change on
		if (!isAttachedRef.current || canResizeRef.current) {
			const cols = Math.max(10, Math.floor((width - paddingRef.current.x * 2 + 0.01) / cell.width))
			const rows = Math.max(2, Math.floor((height - paddingRef.current.y * 2 + 0.01) / cell.height))
			if (cols !== terminal.cols || rows !== terminal.rows) terminal.resize(cols, rows)
		}
		touchLayerRef.current?.layout()
		followCursor()
	}
	const fitRef = useRef(fit)
	fitRef.current = fit
	const followCursorRef = useRef(followCursor)
	followCursorRef.current = followCursor

	// Once it has had a size it stays laid out: a keyboard that leaves the panel no height for a moment
	// must not end the session
	const hasHadSizeRef = useRef(false)
	if (area.width > 0 && area.height > 0) hasHadSizeRef.current = true
	const isLaidOut = hasHadSizeRef.current

	// The session: one terminal and one shell, made once the panel has a size and again only to start over.
	// Resizing changes the terminal's dimensions, never its identity.
	useEffect(() => {
		const host = hostRef.current
		if (!isLaidOut || !host) return
		let cancelled = false
		let socket: WebSocket | undefined
		let shellExited = false
		let bannerTimer: number | undefined
		canResizeRef.current = false
		isAttachedRef.current = false
		setStatus('connecting')

		const terminal = new Terminal({
			fontFamily: FONT_FAMILY,
			fontSize,
			lineHeight: LINE_HEIGHT,
			theme: THEME,
			allowTransparency: true,
			scrollback: SCROLLBACK,
			cursorBlink: true,
		})
		terminal.open(host)
		terminalRef.current = terminal
		fitRef.current()

		const send = (data: string | Uint8Array) => {
			if (socket?.readyState === WebSocket.OPEN) socket.send(data)
		}
		// The size the shell has, to tell it only of changes
		let shellSize = {cols: terminal.cols, rows: terminal.rows}
		const sendSize = () => {
			if (!canResizeRef.current) return
			if (terminal.cols === shellSize.cols && terminal.rows === shellSize.rows) return
			shellSize = {cols: terminal.cols, rows: terminal.rows}
			send(encodeResize(terminal.cols, terminal.rows))
		}

		terminal.onData((data) => {
			// Enter starts over once a session is finished
			if (statusRef.current === 'ended' || statusRef.current === 'failed') {
				if (data === '\r') setAttempt((attempt) => attempt + 1)
				return
			}
			if (ctrlRef.current) {
				setCtrl(false)
				data = controlCharacter(data) ?? data
				endKeyboardWord()
			}
			send(data)
		})
		terminal.onResize(sendSize)
		// Output and cursor movement come constantly, and matter here only while the terminal does not fit.
		// Every change to its size or its room goes through `fit`, which keeps `isOverflowingRef` current.
		const followCursorIfNeeded = () => {
			if (isOverflowingRef.current) followCursorRef.current()
		}
		terminal.onCursorMove(followCursorIfNeeded)
		terminal.onWriteParsed(followCursorIfNeeded)

		// Windows and Linux keep Ctrl+C for the shell. With text selected it copies instead, as their own
		// terminals do, and Ctrl+V pastes. Both go through the browser's copy and paste events, which xterm
		// already serves, so they work over plain HTTP too.
		terminal.attachCustomKeyEventHandler((event) => {
			if (isMac || event.type !== 'keydown' || !event.ctrlKey || event.altKey || event.metaKey) return true
			const key = event.key.toLowerCase()
			// Left to the browser, which answers with a paste event
			if (key === 'v') return false
			if (key !== 'c') return true
			// Ctrl+Shift+C never reaches the shell; without this the browser would open its developer tools
			if (!event.shiftKey && !terminal.hasSelection()) return true
			event.preventDefault()
			// With nothing selected there is nothing to copy, and copying nothing would empty the clipboard
			if (!terminal.hasSelection()) return false
			document.execCommand('copy')
			// Cleared once copied, so the next Ctrl+C reaches the shell
			terminal.clearSelection()
			return false
		})

		// On a touch screen focus would raise the keyboard; there a tap asks for it
		if (!isTouchDeviceRef.current) terminal.focus()

		const connect = async () => {
			// A narrow umbrelOS terminal gets its banner refitted; apps print none
			let banner: ReturnType<typeof createBannerFilter> | undefined
			const releaseBanner = () => {
				window.clearTimeout(bannerTimer)
				if (cancelled) return
				const held = banner?.flush()
				if (held) terminal.write(held)
			}

			socket = await createAuthenticatedTerminalSocket({
				getTicket: () => trpcClient.user.createWebSocketTicket.mutate({target: 'terminal'}),
				// The size is read here, at the last moment, so the shell starts at exactly xterm's size. If the two
				// disagree, the shell wraps lines at a different column and text overwrites itself.
				createSocket: (ticket) => {
					isAttachedRef.current = true
					shellSize = {cols: terminal.cols, rows: terminal.rows}
					if (!appId) banner = createBannerFilter(terminal.cols)
					const path = `/terminal?appId=${appId ?? ''}&rows=${terminal.rows}&cols=${terminal.cols}&ticket=${ticket}`
					const wsProtocol = window.location.protocol === 'https:' ? 'wss://' : 'ws://'
					const port = window.location.port ? `:${window.location.port}` : ''
					const socket = new WebSocket(`${wsProtocol}${window.location.hostname}${port}${path}`)
					socket.binaryType = 'arraybuffer'
					return socket
				},
				isCancelled: () => cancelled,
				onConnected: () => setStatus('open'),
				onDisconnected: () => {
					releaseBanner()
					setCtrl(false)
					setStatus(shellExited ? 'ended' : 'failed')
				},
			})
			if (!socket) return
			if (cancelled) return socket.close()

			socket.onmessage = (event) => {
				if (typeof event.data === 'string') {
					const output = banner ? banner.push(event.data) : event.data
					if (output) terminal.write(output)
					// Held output is shown as it came if the rest of the banner does not follow
					window.clearTimeout(bannerTimer)
					if (banner?.isHolding()) bannerTimer = window.setTimeout(releaseBanner, BANNER_WAIT)
					return
				}
				const message = parseServerMessage(event.data)
				if (message?.type === 'exit') shellExited = true
				if (message?.type === 'ready' && message.resize) {
					canResizeRef.current = true
					// Catch up with any resize since the shell was started
					fitRef.current()
					sendSize()
				}
			}
		}
		void connect()

		return () => {
			cancelled = true
			window.clearTimeout(bannerTimer)
			socket?.close()
			// Before the terminal it listens to; its own effect, which runs after this one, finds it gone
			touchLayerRef.current?.dispose()
			terminal.dispose()
			terminalRef.current = null
			host.style.transform = ''
			host.style.clipPath = ''
			host.style.removeProperty('--terminal-shift')
		}
	}, [appId, attempt, isLaidOut])

	// The touch layer comes and goes with the kind of pointer, which changes when a trackpad or a keyboard
	// case is attached to a tablet. It is kept apart from the session so the shell lives through that.
	useEffect(() => {
		const terminal = terminalRef.current
		const host = hostRef.current
		if (!isTouchDevice || !terminal || !host) return
		const touchLayer = createTouchLayer(terminal, host, {
			label: t('terminal.output'),
			pasteLabel: t('paste'),
			// A finished session takes no typing, so a tap on it does not raise the keyboard
			isLive: () => statusRef.current !== 'ended' && statusRef.current !== 'failed',
		})
		touchLayerRef.current = touchLayer
		return () => {
			touchLayer.dispose()
			if (touchLayerRef.current === touchLayer) touchLayerRef.current = null
		}
	}, [appId, attempt, isLaidOut, isTouchDevice])

	// Refit when the room or the text size changes
	useEffect(() => {
		const terminal = terminalRef.current
		if (!terminal || !isLaidOut) return
		if (terminal.options.fontSize !== fontSize) terminal.options.fontSize = fontSize
		// Nothing to disturb before a shell is attached
		if (!isAttachedRef.current) return fitRef.current()
		const timer = window.setTimeout(() => fitRef.current(), FIT_SETTLE)
		return () => window.clearTimeout(timer)
	}, [area.width, area.height, fontSize, padding.x, padding.y, isLaidOut, status])

	useEffect(() => {
		touchLayerRef.current?.setKeyboardOpen(keyboardOverlap > 0)
	}, [keyboardOverlap, status, isTouchDevice])

	const isFinished = status === 'ended' || status === 'failed'

	// A finished session has nowhere to type: its cursor goes, and what it printed stays to read and copy
	useEffect(() => {
		if (isFinished) terminalRef.current?.write('\x1b[?25l')
	}, [isFinished])

	const startOver = () => {
		setAttempt((attempt) => attempt + 1)
	}

	// Keys from the bar enter the terminal as if typed, so they reach the shell the same way
	const pressKey = (key: TerminalKey) => {
		const terminal = terminalRef.current
		if (!terminal) return
		const ctrl = ctrlRef.current
		if (ctrl) setCtrl(false)
		touchLayerRef.current?.releaseSelection()
		endKeyboardWord()
		terminal.input(keySequence(key, {applicationCursor: terminal.modes.applicationCursorKeysMode, ctrl}))
	}
	const typeText = (text: string) => {
		touchLayerRef.current?.releaseSelection()
		endKeyboardWord()
		terminalRef.current?.input(text)
	}
	// The key bar's paste, where there is a way to the clipboard: on iOS Safari's own Paste button, which
	// works over plain HTTP too, and elsewhere the clipboard API, which only a secure page has. Android
	// over plain HTTP has neither, and there a hold on the terminal brings the system's menu with Paste.
	const canReadClipboard = window.isSecureContext && typeof navigator.clipboard?.readText === 'function'
	const paste = () => {
		// Ctrl is for the next typed character, not for pasted text
		if (ctrlRef.current) setCtrl(false)
		endKeyboardWord()
		const touchLayer = touchLayerRef.current
		if (isIOS && touchLayer) return touchLayer.paste()
		if (!canReadClipboard) return
		touchLayer?.releaseSelection()
		navigator.clipboard.readText().then(
			(text) => {
				if (text) terminalRef.current?.paste(text)
				// What was pasted is usually run or edited next
				terminalRef.current?.focus()
			},
			// Refused: there is nothing to paste
			() => {},
		)
	}

	return (
		// The padding keeps the terminal above the on-screen keyboard; it refits to the room that remains
		<div
			ref={frameRef}
			className={cn(
				'flex min-h-0 w-full flex-1 flex-col',
				// Out over the dialog's own padding
				isEdgeToEdge && '-mx-6 -mb-4 w-[calc(100%+3rem)] md:-mx-8 md:-mb-8 md:w-[calc(100%+4rem)]',
				// Over the window's title bar, see `useKeyboardRoom`
				isLifted && 'relative bg-neutral-950',
			)}
			style={{paddingBottom: keyboardOverlap, marginTop: isLifted ? -lift : undefined}}
		>
			<div
				data-native-context-menu
				data-touch={isTouchDevice ? '' : undefined}
				data-session={isFinished ? 'over' : 'live'}
				className={cn(
					'umbrel-terminal flex min-h-0 w-full flex-1 flex-col overflow-hidden bg-black/50',
					isEdgeToEdge ? 'border-t border-white/6' : 'rounded-12',
					// Against the keyboard the corners are square; otherwise they are the window's own
					isEdgeToEdge && keyboardOverlap === 0 && 'rounded-b-(--window-radius)',
				)}
				style={
					{
						'--terminal-padding-x': `${padding.x}px`,
						'--terminal-padding-y': `${padding.y}px`,
					} as React.CSSProperties
				}
			>
				<div ref={areaRef} className='relative min-h-0 flex-1 overflow-hidden'>
					{/* Using `tracking-normal` and `text-rendering: unset` to prevent cursor text selection from not selecting the correct text */}
					<div
						ref={hostRef}
						className={cn('absolute inset-0 tracking-normal', isFinished && 'opacity-60')}
						style={{textRendering: 'unset'}}
					/>
				</div>
				{isFinished ? (
					<div className='flex min-h-[52px] shrink-0 animate-in items-center justify-between gap-3 border-t border-white/6 py-1.5 ps-3.5 pe-1.5 duration-200 fade-in'>
						<p className='text-13 leading-tight -tracking-2 text-white/60'>
							{status === 'ended' ? t('terminal.session-ended') : t('terminal.connection-failed')}
						</p>
						<Button size='sm' className='shrink-0' onClick={startOver}>
							{status === 'ended' ? t('terminal.new-session') : t('reconnect')}
						</Button>
					</div>
				) : (
					isTouchDevice && (
						<TerminalKeyBar
							ctrlArmed={ctrlArmed}
							compact={isLifted}
							onCtrl={() => setCtrl(!ctrlRef.current)}
							onKey={pressKey}
							onText={typeText}
							onPaste={isIOS || canReadClipboard ? paste : undefined}
						/>
					)
				)}
			</div>
		</div>
	)
}
