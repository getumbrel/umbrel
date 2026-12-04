import {useTranslation} from 'react-i18next'
import {RiFileCopyFill, RiFileTransferFill, RiTimeLine} from 'react-icons/ri'

import {CircularProgress} from '@/features/files/components/shared/circular-progress'
import {IslandPill} from '@/modules/floating-island/pill'
import {formatNumberI18n} from '@/utils/number'

export function MinimizedContent({
	progress,
	count,
	label,
	eta,
	type,
	isPreparing,
}: {
	progress: number
	count: number
	// Replaces the item count when set (a lone operation shows its name)
	label?: string
	eta: string
	type: 'copy' | 'move' | 'mixed'
	isPreparing: boolean
}) {
	const {t, i18n} = useTranslation()
	return (
		<IslandPill
			glyph={
				<CircularProgress progress={progress}>
					{type === 'copy' && <RiFileCopyFill className='h-3 w-3 text-white/60' />}
					{type === 'move' && <RiFileTransferFill className='h-3 w-3 text-white/60' />}
					{type === 'mixed' && <RiTimeLine className='h-3 w-3 text-white/60' />}
				</CircularProgress>
			}
			label={
				label ??
				t('files-listing.item-count', {
					formattedCount: formatNumberI18n({n: count, showDecimals: false, locale: i18n.language}),
					count,
				})
			}
			detail={isPreparing ? t('files-operations-island.preparing') : eta}
		/>
	)
}
