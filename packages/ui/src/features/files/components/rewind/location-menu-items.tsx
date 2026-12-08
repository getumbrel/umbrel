import {useTranslation} from 'react-i18next'
import {TbCheck} from 'react-icons/tb'

import {DropdownMenuItem} from '@/components/ui/dropdown-menu'
import {BackupDeviceIcon} from '@/features/backups/components/backup-device-icon'
import {useDescribeBackupLocation} from '@/features/backups/hooks/use-describe-backup-location'
import {formatFilesystemDate} from '@/features/files/utils/format-filesystem-date'
import {useLanguage} from '@/hooks/use-language'

// The places backups are kept, as the rows of a menu: the one asked before
// Rewind opens, and the one in its header. A place out of reach cannot be chosen.
export function LocationMenuItems({
	repositories,
	isConnected,
	selectedId,
	onSelect,
}: {
	repositories: {id: string; path: string; lastBackup?: unknown}[]
	isConnected: (id: string) => boolean
	selectedId: string | null
	onSelect: (id: string) => void
}) {
	const {t} = useTranslation()
	const [lang] = useLanguage()
	const describeBackupLocation = useDescribeBackupLocation()
	return repositories.map((repo) => {
		const connected = isConnected(repo.id)
		return (
			<DropdownMenuItem
				key={repo.id}
				disabled={!connected}
				onSelect={() => onSelect(repo.id)}
				className='gap-2.5 px-2 py-1.5'
			>
				<BackupDeviceIcon path={repo.path} connected={connected} className='size-8 shrink-0' />
				<span className='flex min-w-0 flex-1 flex-col gap-0.5'>
					<span className='truncate'>{describeBackupLocation(repo.path).name}</span>
					<span className='truncate text-11 font-normal text-white/50'>
						{!connected
							? t('backups-configure.not-connected')
							: repo.lastBackup
								? `${t('backups-configure.last-backup')}: ${formatFilesystemDate(Number(repo.lastBackup), lang)}`
								: t('backups-restore.no-backups-yet')}
					</span>
				</span>
				{repo.id === selectedId ? <TbCheck className='size-4 shrink-0 text-white/80' strokeWidth={2.5} /> : null}
			</DropdownMenuItem>
		)
	})
}
