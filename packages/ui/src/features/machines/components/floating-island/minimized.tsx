import {CircularProgress} from '@/features/files/components/shared/circular-progress'
import {OsIcon} from '@/features/machines/components/os-icon'
import type {Machine} from '@/features/machines/types'
import {IslandPill} from '@/modules/floating-island/pill'
import {t} from '@/utils/i18n'

export function MinimizedContent({machines}: {machines: Machine[]}) {
	const progress = Math.min(
		99,
		machines.reduce((total, machine) => total + (machine.installProgress ?? 0), 0) / machines.length,
	)
	const label = machines.length === 1 ? machines[0].name : t('machines.machines-count', {count: machines.length})

	return (
		<IslandPill
			glyph={
				<CircularProgress progress={progress}>
					<OsIcon osId={machines[0].osId} state='installing' className='size-3' />
				</CircularProgress>
			}
			label={label}
			detail={`${Math.round(progress)}%`}
		/>
	)
}
