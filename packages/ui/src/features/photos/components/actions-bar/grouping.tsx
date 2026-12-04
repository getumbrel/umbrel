import {useTranslation} from 'react-i18next'

import {FilterPills} from '@/components/ui/edge-controls'
import {LevelMenu} from '@/features/photos/components/actions-bar/level-menu'
import {RollIn} from '@/features/photos/components/actions-bar/roll-in'
import {useGrouping} from '@/features/photos/components/actions-bar/use-grouping'

// Years / months / days, as three pills (see useGrouping): each a tap away,
// how the bar has it wherever it has the room
export function GroupingPills() {
	const {t} = useTranslation()
	const {value, pick, label} = useGrouping()
	return (
		<FilterPills
			value={value}
			onValueChange={pick}
			ariaLabel={label}
			tabs={[
				{id: 'days', label: t('photos-actions.zoom.days')},
				{id: 'months', label: t('photos-actions.zoom.months')},
				{id: 'years', label: t('photos-actions.zoom.years')},
			]}
		/>
	)
}

// The grouping where the bar may run short of room for the three side by
// side (see useNarrowedRoom): `folded`, they roll shut as the one pill that
// opens them (see LevelMenu) opens in their place, and back
export function Grouping({folded}: {folded: boolean}) {
	return (
		<>
			<RollIn open={!folded}>
				<GroupingPills />
			</RollIn>
			<RollIn open={folded} className='shrink-0'>
				<LevelMenu align='start' className='whitespace-nowrap' />
			</RollIn>
		</>
	)
}
