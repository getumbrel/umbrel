import {useEffect, useRef} from 'react'
import {useTranslation} from 'react-i18next'
import {TbArrowDown, TbArrowLeft, TbArrowRight, TbArrowUp} from 'react-icons/tb'

import {cn} from '@/lib/utils'

import type {TerminalKey} from './terminal-keys'

// A phone's keyboard has no Esc, Tab, Ctrl or arrows, and hides the symbols a
// shell uses most two layers down. This row sits between the terminal and the
// keyboard and supplies them. The first seven fit a phone's width; the symbols
// are a swipe along the row away.

const HOLD_DELAY = 380
const REPEAT_INTERVAL = 70
const SYMBOLS = ['/', '-', '|', '~'] as const

export function TerminalKeyBar({
	ctrlArmed,
	compact = false,
	onCtrl,
	onKey,
	onText,
}: {
	ctrlArmed: boolean
	/** A lower row, for when every row of the terminal counts */
	compact?: boolean
	onCtrl: () => void
	onKey: (key: TerminalKey) => void
	onText: (text: string) => void
}) {
	const {t} = useTranslation()
	return (
		<div
			role='toolbar'
			aria-label={t('terminal.keys')}
			className={cn(
				'umbrel-hide-scrollbar flex shrink-0 touch-pan-x gap-1 overflow-x-auto overscroll-x-contain border-t border-white/6 p-2',
				compact && 'p-1 [&>button]:h-8',
			)}
		>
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
	onPress,
}: {
	children: React.ReactNode
	ariaLabel?: string
	/** Set for a key that stays down, such as Ctrl */
	pressed?: boolean
	/** Held down, the key repeats as a hardware key does */
	repeats?: boolean
	mono?: boolean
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
				'flex h-9 min-w-10 flex-1 shrink-0 items-center justify-center rounded-8 bg-white/8 px-2 text-13 font-medium -tracking-2 text-white/80 outline-hidden transition-[background-color,color,transform] duration-100 select-none active:scale-95 active:bg-white/20',
				mono && 'font-mono text-15',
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
