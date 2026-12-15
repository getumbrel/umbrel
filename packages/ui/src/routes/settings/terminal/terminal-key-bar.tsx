import {useEffect, useRef} from 'react'
import {useTranslation} from 'react-i18next'
import {TbArrowDown, TbArrowLeft, TbArrowRight, TbArrowUp} from 'react-icons/tb'

import {cn} from '@/lib/utils'

import type {TerminalKey} from './terminal-keys'

// A phone's keyboard has no Esc, Tab, Ctrl or arrows, and hides the symbols a
// shell uses most two layers down. This row sits between the terminal and the
// keyboard and supplies them, with Paste, which on a touch screen is otherwise
// a hold and a menu away. The keys before the symbols share a phone's width,
// narrowing a little on a small one; the symbols are a swipe along the row away.

const HOLD_DELAY = 380
const REPEAT_INTERVAL = 70
const SYMBOLS = ['/', '-', '|', '~'] as const
// The gap between keys, `gap-1`
const GAP = 4
// Paste is a word where the others are a legend or an arrow, and keeps the width to be read: `min-w-11`
const PASTE_WIDTH = 44

export function TerminalKeyBar({
	ctrlArmed,
	compact = false,
	onCtrl,
	onKey,
	onText,
	onPaste,
}: {
	ctrlArmed: boolean
	/** A lower row, for when every row of the terminal counts */
	compact?: boolean
	onCtrl: () => void
	onKey: (key: TerminalKey) => void
	onText: (text: string) => void
	/** Left out where the page has no way to the clipboard of its own */
	onPaste?: () => void
}) {
	const {t} = useTranslation()
	// Esc, Tab, Ctrl and the arrows share the row's width with Paste, where there is one
	const taken = 6 * GAP + (onPaste ? GAP + PASTE_WIDTH : 0)
	return (
		<div
			role='toolbar'
			aria-label={t('terminal.keys')}
			className={cn(
				'umbrel-hide-scrollbar flex shrink-0 touch-pan-x gap-1 overflow-x-auto overscroll-x-contain border-t border-white/6 p-2',
				compact && 'p-1 [&>button]:h-8',
			)}
			style={
				{
					// No key is narrower than this: as wide as lets those seven fill the row, within reason
					'--key-width': `clamp(34px, calc((100% - ${taken}px) / 7), 40px)`,
				} as React.CSSProperties
			}
		>
			{/* First, so it is always in view */}
			{onPaste && (
				<Key wide onPress={onPaste}>
					paste
				</Key>
			)}
			<Key onPress={() => onKey('esc')}>esc</Key>
			<Key onPress={() => onKey('tab')}>tab</Key>
			<Key onPress={onCtrl} pressed={ctrlArmed}>
				ctrl
			</Key>
			<Key repeats ariaLabel={t('terminal.key-up')} onPress={() => onKey('up')}>
				<TbArrowUp className='size-4' />
			</Key>
			<Key repeats ariaLabel={t('terminal.key-down')} onPress={() => onKey('down')}>
				<TbArrowDown className='size-4' />
			</Key>
			<Key repeats ariaLabel={t('terminal.key-left')} onPress={() => onKey('left')}>
				<TbArrowLeft className='size-4' />
			</Key>
			<Key repeats ariaLabel={t('terminal.key-right')} onPress={() => onKey('right')}>
				<TbArrowRight className='size-4' />
			</Key>
			{SYMBOLS.map((symbol) => (
				<Key key={symbol} mono onPress={() => onText(symbol)}>
					{symbol}
				</Key>
			))}
		</div>
	)
}

function Key({
	children,
	ariaLabel,
	pressed,
	repeats = false,
	mono = false,
	wide = false,
	onPress,
}: {
	children: React.ReactNode
	ariaLabel?: string
	/** Set for a key that stays down, such as Ctrl */
	pressed?: boolean
	/** Held down, the key repeats as a hardware key does */
	repeats?: boolean
	mono?: boolean
	wide?: boolean
	onPress: () => void
}) {
	const hold = useRef<{delay?: number; interval?: number; repeated: boolean}>({repeated: false})
	const onPressRef = useRef(onPress)
	onPressRef.current = onPress

	const release = () => {
		window.clearTimeout(hold.current.delay)
		window.clearInterval(hold.current.interval)
	}
	useEffect(() => release, [])

	return (
		<button
			type='button'
			tabIndex={-1}
			aria-label={ariaLabel}
			aria-pressed={pressed}
			className={cn(
				'flex h-9 min-w-(--key-width) flex-1 shrink-0 items-center justify-center rounded-8 bg-white/8 text-13 font-medium -tracking-2 text-white/80 outline-hidden transition-[background-color,color,transform] duration-100 select-none active:scale-95 active:bg-white/20',
				mono && 'font-mono text-15',
				wide && 'min-w-11',
				pressed && 'bg-white text-black active:bg-white',
			)}
			// The press must not take focus from the terminal, or the keyboard would close
			onPointerDown={(event) => {
				event.preventDefault()
				if (!repeats) return
				release()
				hold.current.repeated = false
				hold.current.delay = window.setTimeout(() => {
					hold.current.repeated = true
					onPressRef.current()
					hold.current.interval = window.setInterval(() => onPressRef.current(), REPEAT_INTERVAL)
				}, HOLD_DELAY)
			}}
			onMouseDown={(event) => event.preventDefault()}
			onPointerUp={release}
			onPointerCancel={release}
			onPointerLeave={release}
			onContextMenu={(event) => event.preventDefault()}
			onClick={() => {
				// The hold already sent its presses
				if (hold.current.repeated) {
					hold.current.repeated = false
					return
				}
				onPress()
			}}
		>
			{children}
		</button>
	)
}
