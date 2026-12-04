import {Eye, Lock} from 'lucide-react'
import {useTranslation} from 'react-i18next'

import {DarkTooltip} from '@/components/ui/dark-tooltip'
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
	const label = t('photos-hidden.lock')
	if (iconOnly)
		return (
			<DarkTooltip label={label} side='bottom'>
				<PillButton icon={Lock} aria-label={label} onClick={lock} />
			</DarkTooltip>
		)
	return (
		<PillButton icon={Lock} onClick={lock}>
			{label}
		</PillButton>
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
	const label = t('photos-people.stop-hiding-ellipsis')
	const stop = () => shown && void stopHidingPhotos(shown)
	return (
		<RollIn open={narrowed !== undefined} className={cn('shrink-0', className)}>
			{iconOnly ? (
				<DarkTooltip label={label} side='bottom'>
					<PillButton icon={Eye} aria-label={label} onClick={stop} />
				</DarkTooltip>
			) : (
				<PillButton icon={Eye} className='whitespace-nowrap' onClick={stop}>
					{label}
				</PillButton>
			)}
		</RollIn>
	)
}
