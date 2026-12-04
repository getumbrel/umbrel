import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import {Check, ChevronDown} from 'lucide-react'
import {useTranslation} from 'react-i18next'

import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {PillButton} from '@/components/ui/edge-controls'
import {dropdownClasses} from '@/components/ui/shared/menu'
import {useGrouping} from '@/features/photos/components/actions-bar/use-grouping'
import {LEVELS_OFFERED, parseLevel} from '@/features/photos/components/timeline-cards/level'
import {cn} from '@/lib/utils'

// How the pill is drawn, which what measures it draws too (see useNarrowedRoom)
export const levelPillClass = 'gap-1 ps-3.5 pe-2.5'
export const levelChevronClass = 'size-3.5 shrink-0 opacity-70'

// The Library's level where the bar has no room for its three pills (a phone,
// a tablet upright): one small pill that names the level it is at and opens
// the three to choose from. In the bar, as the pills are, so it is where the
// date it changes is and never over the photos. A desktop's bar has it for
// an album's grouping where the album's Share has taken the three's room
// (see ActionsBar).
// (Hidden's bar has it too, for its grouping, where a person's photos being
// picked out leaves the three no room: see Grouping. There it opens from its
// start, being the first of the bar's controls.)
export function LevelMenu({className, align = 'end'}: {className?: string; align?: 'start' | 'end'}) {
	const {t} = useTranslation()
	const {value: level, pick, label} = useGrouping()
	const labels = {
		years: t('photos-actions.zoom.years'),
		months: t('photos-actions.zoom.months'),
		days: t('photos-actions.zoom.days'),
	}
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<PillButton
					className={cn(levelPillClass, className)}
					// (What it is, then what it says: the level alone names nothing)
					aria-label={`${label}, ${labels[level]}`}
				>
					{labels[level]}
					<ChevronDown aria-hidden className={levelChevronClass} />
				</PillButton>
			</DropdownMenuTrigger>
			<DropdownMenuContent align={align} aria-label={label}>
				{/* One of three, said as that to a screen reader, and drawn as the
				    menus' checked items are: a tick after the one it is at */}
				<DropdownMenuPrimitive.RadioGroup
					value={level}
					onValueChange={(picked) => {
						const next = parseLevel(picked)
						if (next) pick(next)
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
