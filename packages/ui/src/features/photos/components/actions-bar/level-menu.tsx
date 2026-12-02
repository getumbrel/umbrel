import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import {Check, ChevronDown} from 'lucide-react'
import {useTranslation} from 'react-i18next'

import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {PillButton} from '@/components/ui/edge-controls'
import {dropdownClasses} from '@/components/ui/shared/menu'
import {LEVELS_OFFERED, parseLevel} from '@/features/photos/components/timeline-cards/level'
import {useLibraryLevels} from '@/features/photos/components/timeline-cards/use-library-levels'
import {cn} from '@/lib/utils'

// The Library's level where the bar has no room for its three pills (a phone,
// a tablet upright): one small pill that names the level it is at and opens
// the three to choose from. In the bar, as the pills are, so it is where the
// date it changes is and never over the photos.
export function LevelMenu({className}: {className?: string}) {
	const {t} = useTranslation()
	const {level, setLevel} = useLibraryLevels()
	const labels = {
		years: t('photos-actions.zoom.years'),
		months: t('photos-actions.zoom.months'),
		days: t('photos-actions.zoom.days'),
	}
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<PillButton
					className={cn('gap-1 ps-3.5 pe-2.5', className)}
					// (What it is, then what it says: the level alone names nothing)
					aria-label={`${t('photos-actions.level-label')}, ${labels[level]}`}
				>
					{labels[level]}
					<ChevronDown aria-hidden className='size-3.5 opacity-70' />
				</PillButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' aria-label={t('photos-actions.level-label')}>
				{/* One of three, said as that to a screen reader, and drawn as the
				    menus' checked items are: a tick after the one it is at */}
				<DropdownMenuPrimitive.RadioGroup
					value={level}
					onValueChange={(picked) => {
						const next = parseLevel(picked)
						if (next) setLevel(next)
					}}
				>
					{LEVELS_OFFERED.map((id) => (
						<DropdownMenuPrimitive.RadioItem key={id} value={id} className={dropdownClasses.checkboxItem.root}>
							{labels[id]}
							<DropdownMenuPrimitive.ItemIndicator className={dropdownClasses.checkboxItem.indicatorWrapper}>
								<Check className='h-4 w-4' />
							</DropdownMenuPrimitive.ItemIndicator>
						</DropdownMenuPrimitive.RadioItem>
					))}
				</DropdownMenuPrimitive.RadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
