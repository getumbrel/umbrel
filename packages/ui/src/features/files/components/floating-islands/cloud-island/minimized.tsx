import {useTranslation} from 'react-i18next'

import {CloudIcon} from '@/features/files/assets/cloud-icon'
import {CircularProgress} from '@/features/files/components/shared/circular-progress'
import {useAnimatedNumber} from '@/features/files/hooks/use-animated-number'
import {IslandPill} from '@/modules/floating-island/pill'

import type {CloudIslandRow} from './index'

export function MinimizedContent({rows, totalPercent}: {rows: CloudIslandRow[]; totalPercent?: number}) {
	const {t} = useTranslation()
	const animatedPercent = useAnimatedNumber(totalPercent)
	const label = rows.length === 1 ? rows[0].name : t('files-cloud.island-count', {count: rows.length})

	return (
		<IslandPill
			glyph={
				<CircularProgress progress={animatedPercent ?? 0}>
					<CloudIcon className='size-3' />
				</CircularProgress>
			}
			label={label}
			detail={animatedPercent !== undefined && `${Math.round(animatedPercent)}%`}
		/>
	)
}
