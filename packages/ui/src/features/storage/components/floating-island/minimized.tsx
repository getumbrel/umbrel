import {useTranslation} from 'react-i18next'

import {IslandPill} from '@/modules/floating-island/pill'

import {DataStreamIconMini, type DriveVariant} from './data-stream-icon'
import {islandProgress, raidOperationLabels, type IslandRaidProgress} from './index'

// No restart countdown here - island is force-expanded when rebooting (see index.tsx)
export function MinimizedContent({
	operation,
	deviceType = 'ssd',
	mirrored = false,
}: {
	operation: IslandRaidProgress
	deviceType?: DriveVariant
	mirrored?: boolean
}) {
	const {t} = useTranslation()
	const label = t(raidOperationLabels[operation.type])
	const isActive = operation.state !== 'finished' && operation.state !== 'complete' && operation.state !== 'canceled'

	return (
		<IslandPill
			glyph={<DataStreamIconMini size={20} isActive={isActive} variant={deviceType} />}
			label={label}
			detail={`${Math.floor(islandProgress(operation, mirrored).progress)}%`}
		/>
	)
}
