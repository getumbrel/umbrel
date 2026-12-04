import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbInfoCircle} from 'react-icons/tb'

import {Tooltip, TooltipContent, TooltipTrigger} from '@/components/ui/tooltip'
import {cn} from '@/lib/utils'

// The small "i" beside a label, with a sentence or two behind it for whoever
// wants to know more. It opens on hover and on focus, and on a tap too: a
// tooltip that only answers a pointer is a dead icon on a phone.
export function InfoTooltip({
	children,
	className,
	contentClassName,
}: {
	children: React.ReactNode
	className?: string
	contentClassName?: string
}) {
	const {t} = useTranslation()
	const [open, setOpen] = useState(false)
	return (
		<Tooltip open={open} onOpenChange={setOpen} delayDuration={150}>
			<TooltipTrigger asChild>
				<button
					type='button'
					aria-label={t('more-info')}
					onClick={() => setOpen((open) => !open)}
					className={cn(
						// The icon is 14px. The button reaches 8px past it on every side
						// without taking that room in the layout, so a thumb can find it.
						'relative shrink-0 rounded-full text-white/30 transition-colors after:absolute after:-inset-2 hover:text-white/60 focus:outline-hidden focus-visible:ring-2 focus-visible:ring-white/20 data-[state$=open]:text-white/60',
						className,
					)}
				>
					<TbInfoCircle className='size-3.5' />
				</button>
			</TooltipTrigger>
			{/* Drawn outside the dialog or sheet it is in, so their edges never crop it */}
			<TooltipContent
				side='top'
				collisionPadding={12}
				className={cn(
					'z-50 max-w-60 rounded-8 border-hpx border-white/10 px-3 py-2 text-center text-12 leading-snug text-white/90 shadow-xl [--tooltip-background:var(--color-neutral-800)]',
					contentClassName,
				)}
			>
				{children}
			</TooltipContent>
		</Tooltip>
	)
}
