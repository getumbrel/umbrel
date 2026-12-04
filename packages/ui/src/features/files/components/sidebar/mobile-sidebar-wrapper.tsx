import {animate, AnimatePresence, motion, useMotionValue} from 'motion/react'
import {useEffect, useRef, useState} from 'react'
import {createPortal} from 'react-dom'
import {useTranslation} from 'react-i18next'

import {cn} from '@/lib/utils'

interface MobileSidebarProps {
	children: React.ReactNode
	isOpen: boolean
	onClose: () => void
	// The drawer's accessible name
	label: string
}

export function MobileSidebarWrapper({children, isOpen, onClose, label}: MobileSidebarProps) {
	const {t} = useTranslation()
	const x = useMotionValue(0)
	const panelRef = useRef<HTMLDivElement>(null)
	const onCloseRef = useRef(onClose)
	onCloseRef.current = onClose

	// The drawer belongs to its window: it slides over the window's content, is
	// cut by the window's corners, and dims the window and nothing else. So it
	// is laid out in the window itself (its slot, which spans it), found from
	// where this is rendered. A window only moves by transform while it opens
	// and closes, so `fixed` alone would mean the window in those moments and
	// the screen the rest of the time, where the drawer ran past the window's
	// top and side. Outside a window (Rewind's own browser) it is `fixed`, and
	// what holds it there is the card it is in.
	const [anchor, setAnchor] = useState<HTMLSpanElement | null>(null)
	const windowSlot = anchor?.closest<HTMLElement>('[data-window-slot]') ?? null
	const position = windowSlot ? 'absolute' : 'fixed'

	// While open the drawer has the keyboard, as a dialog would: focus moves in,
	// Escape closes it (and nothing beneath), and focus goes back on close
	useEffect(() => {
		if (!isOpen) return
		const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null
		panelRef.current?.focus({preventScroll: true})
		const handleKeyDown = (event: KeyboardEvent) => {
			// Only from inside the drawer: a dialog opened from it (Add network share)
			// sits on top and takes its own Escape
			if (event.key !== 'Escape' || !panelRef.current?.contains(event.target as Node)) return
			event.stopPropagation()
			onCloseRef.current()
		}
		window.addEventListener('keydown', handleKeyDown, {capture: true})
		return () => {
			window.removeEventListener('keydown', handleKeyDown, {capture: true})
			if (opener?.isConnected) opener.focus({preventScroll: true})
		}
	}, [isOpen])

	const handleDragEnd = (event: any, {offset, velocity}: any) => {
		// With no button to close it, swiping the drawer away has to be easy: a
		// drag a third of the way across closes it, and so does a flick, however
		// short. Anything less springs back.
		const shouldClose = offset.x < -80 || (offset.x < -16 && velocity.x < -300)

		if (shouldClose) onClose()
		else animate(x, 0, {type: 'spring', stiffness: 400, damping: 40})
	}

	const drawer = (
		<AnimatePresence>
			{isOpen && (
				<>
					{/* Backdrop */}
					<motion.div
						initial={{opacity: 0}}
						animate={{opacity: 1}}
						exit={{opacity: 0}}
						transition={{duration: 0.2}}
						className={cn(position, 'inset-0 z-40 bg-black/50', !windowSlot && 'h-[100svh] w-[100svw]')}
						onClick={onClose}
					/>
					{/* Sidebar */}
					<motion.div
						ref={panelRef}
						role='dialog'
						aria-modal='true'
						aria-label={label}
						tabIndex={-1}
						drag='x'
						dragConstraints={{left: -256, right: 0}}
						dragElastic={0.2}
						dragMomentum={false}
						onDragEnd={handleDragEnd}
						initial={{x: '-100%'}}
						animate={{x: 0}}
						exit={{x: '-100%'}}
						transition={{type: 'spring', damping: 20, stiffness: 200}}
						style={{x}}
						// A column as tall as the window it slides over, from its top edge
						// to its bottom one under the dock. The list starts as far from
						// the top as it stands from the side; clearing the dock is up to
						// what's inside, which knows what should stop above it and what
						// may scroll beneath it.
						className={cn(
							position,
							'inset-y-0 left-0 z-50 -ml-10 flex w-[256px] flex-col border-r border-white/10 bg-black pt-4 pl-14 outline-hidden md:-ml-3',
						)}
					>
						{/* The actual <Sidebar /> component will be passed in as children */}
						{children}
						{/* No close button to look at: the drawer closes by tapping
						    beside it, swiping it away, or choosing a place. Assistive
						    tech and switch users still get one, last in the drawer. */}
						<button type='button' onClick={onClose} className='sr-only'>
							{t('close')}
						</button>
						{/* Full height drag area with centered visual handle */}
						<div className='absolute top-0 right-[-12px] h-full w-3'>
							{/* Invisible touch target */}
							<div className='absolute inset-0 w-full' />
							{/* Visual handle centered */}
							<div className='absolute top-1/2 left-0 flex h-16 w-full -translate-y-1/2 items-center justify-center'>
								<div className='h-12 w-1 rounded-full bg-white/20' />
							</div>
						</div>
					</motion.div>
				</>
			)}
		</AnimatePresence>
	)

	return (
		<>
			<span ref={setAnchor} hidden />
			{windowSlot ? createPortal(drawer, windowSlot) : drawer}
		</>
	)
}
