import * as TooltipPrimitive from '@radix-ui/react-tooltip'
import {Eye, Lock} from 'lucide-react'
import {useTranslation} from 'react-i18next'

import {darkTooltipClass} from '@/components/ui/dark-tooltip'
import {PillButton} from '@/components/ui/edge-controls'
import {RollIn, useKept} from '@/features/photos/components/actions-bar/roll-in'
import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {useHidePhotos} from '@/features/photos/components/people/use-hide-photos'
import {useHiddenPeople} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'

// Hidden, unlocked: the way to lock it again without closing Photos (which
// locks it too)
export function HiddenActions({iconOnly = false}: {iconOnly?: boolean}) {
	const {t} = useTranslation()
	const {lock} = usePhotosHidden()
	return <FoldingPill icon={Lock} label={t('photos-hidden.lock')} folded={iconOnly} onClick={lock} />
}

// A pill that has its words where the bar has room for them and is its glyph
// where it has not (see useNarrowedRoom), and is one button either way: the
// words roll shut after the glyph and open again, so the pill changes width
// as everything beside it does and never between two frames. Its glyph says
// the words to a pointer that stops on it.
function FoldingPill({
	icon,
	label,
	folded,
	onClick,
}: {
	icon: React.ComponentType<{className?: string}>
	label: string
	folded: boolean
	onClick: () => void
}) {
	return (
		// (Its words are shut by leaving the pill, not kept open for a pointer to
		// reach: one that goes from this pill to the one beside it is told that
		// one's at once, and a pill with nothing to show is never left open)
		<TooltipPrimitive.Root delayDuration={250} disableHoverableContent>
			<TooltipPrimitive.Trigger asChild>
				<PillButton
					icon={icon}
					aria-label={label}
					onClick={onClick}
					// (A glyph's pill is 44px: 14 either side of it, where its words have 16)
					className={cn(
						'gap-0 whitespace-nowrap transition-[padding,background-color,opacity,transform] duration-[250ms] ease-[cubic-bezier(0.215,0.61,0.355,1)] motion-reduce:transition-[background-color,opacity]',
						folded ? 'px-3.5' : 'px-4',
					)}
				>
					<span
						aria-hidden
						className={cn(
							'grid transition-[grid-template-columns,opacity,margin] duration-[250ms] ease-[cubic-bezier(0.215,0.61,0.355,1)] motion-reduce:transition-none',
							folded ? 'grid-cols-[0fr] opacity-0' : 'ms-1.5 grid-cols-[1fr] opacity-100',
						)}
					>
						<span className='min-w-0 overflow-hidden'>{label}</span>
					</span>
				</PillButton>
			</TooltipPrimitive.Trigger>
			{/* (Only its glyph has anything to say that is not already read on it) */}
			{folded && (
				<TooltipPrimitive.Portal>
					<TooltipPrimitive.Content
						side='bottom'
						sideOffset={8}
						className={cn(
							darkTooltipClass,
							'z-50 animate-in fade-in-0 zoom-in-95 slide-in-from-top-1 data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=closed]:zoom-out-95',
						)}
					>
						{label}
					</TooltipPrimitive.Content>
				</TooltipPrimitive.Portal>
			)}
		</TooltipPrimitive.Root>
	)
}

// Which of the hidden people Hidden is narrowed to, if any (see HiddenPeople)
export function useNarrowedTo() {
	const {person} = usePhotosHidden()
	const {people} = useHiddenPeople()
	return people.find(({id}) => id === person)
}

// Hidden narrowed to one of the hidden people (see HiddenPeople): the way to
// stop hiding their photos. What is done to the view on screen is done from
// the bar, so it is here, beside Lock, and only while someone is picked (see
// RollIn). Where the bar has no room for its words (see useNarrowedRoom, and
// a tablet's bar) it is its glyph, which says them to a pointer that stops on
// it. It asks first (see HidePhotosDialog).
export function StopHidingAction({iconOnly = false, className}: {iconOnly?: boolean; className?: string}) {
	const {t} = useTranslation()
	const {stopHidingPhotos} = useHidePhotos()
	const narrowed = useNarrowedTo()
	// (Who it was about is who it still names while it rolls away)
	const shown = useKept(narrowed)
	// … in the form it had: the bar has all its room back the moment nobody is
	// picked, and a glyph that opened into its words as it rolled away would
	// push everything beside it out before letting it back
	const folded = useKept(narrowed ? iconOnly : undefined) ?? iconOnly
	const stop = () => shown && void stopHidingPhotos(shown)
	return (
		<RollIn open={narrowed !== undefined} className={cn('shrink-0', className)}>
			<FoldingPill icon={Eye} label={t('photos-people.stop-hiding-ellipsis')} folded={folded} onClick={stop} />
		</RollIn>
	)
}
