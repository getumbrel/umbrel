import {useTranslation} from 'react-i18next'
import {TbHistory} from 'react-icons/tb'

import {CircularProgress} from '@/features/files/components/shared/circular-progress'
import {IslandPill} from '@/modules/floating-island/pill'

export function MinimizedContent({progress}: {count: number; progress: number}) {
	const {t} = useTranslation()
	return (
		<IslandPill
			glyph={
				<CircularProgress progress={progress}>
					<TbHistory size={12} />
				</CircularProgress>
			}
			label={t('backups-floating-island.backing-up')}
			detail={`${Math.round(progress)}%`}
		/>
	)
}
