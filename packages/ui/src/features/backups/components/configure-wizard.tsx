import {ArrowLeft, ChevronRight, Loader2} from 'lucide-react'
import {AnimatePresence, motion} from 'motion/react'
import * as React from 'react'
import {useTranslation} from 'react-i18next'
import {useNavigate} from 'react-router-dom'

import {FadeScroller} from '@/components/fade-scroller'
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import {Button} from '@/components/ui/button'
import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {ImmersiveDialogSeparator, ImmersiveDialogTitle} from '@/components/ui/immersive-dialog'
import {PickList, PickListAdd, PickListHeading} from '@/components/ui/pick-list'
import umbrelPrivateCloudIcon from '@/features/backups/assets/umbrel-private-cloud-icon.png'
import {BackupDeviceIcon} from '@/features/backups/components/backup-device-icon'
import {BackupsExclusions} from '@/features/backups/components/backups-exclusions'
import {
	useBackupProgress,
	useBackups,
	useRepositoryBackups,
	useRepositorySize,
	useTriggerBackupForRepo,
} from '@/features/backups/hooks/use-backups'
import {useDescribeBackupLocation} from '@/features/backups/hooks/use-describe-backup-location'
import {isRepoConnected} from '@/features/backups/utils/backup-location-helpers'
import {sortBackupsByTimeDesc} from '@/features/backups/utils/sort'
import externalStorageIcon from '@/features/files/assets/external-storage-icon.png'
import nasIcon from '@/features/files/assets/nas-icon-active.png'
import umbrelDeviceIcon from '@/features/files/assets/umbrel-device-icon-active.png'
import {EXTERNAL_STORAGE_PATH, NETWORK_STORAGE_PATH} from '@/features/files/constants'
import {useExternalStorage} from '@/features/files/hooks/use-external-storage'
import {useNetworkStorage} from '@/features/files/hooks/use-network-storage'
import {formatFilesystemDate} from '@/features/files/utils/format-filesystem-date'
import {formatFilesystemSize} from '@/features/files/utils/format-filesystem-size'
import {useIsSmallMobile} from '@/hooks/use-is-mobile'
import {useLanguage} from '@/hooks/use-language'
import {cn} from '@/lib/utils'

// MAIN COMPONENT

export function BackupsConfigureWizard() {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const {repositories, isLoadingRepositories, forgetRepository, isForgettingRepository} = useBackups()
	const {doesHostHaveMountedShares, isLoadingShares} = useNetworkStorage()
	const {disks, isLoadingExternalStorage} = useExternalStorage()

	const [viewRepoId, setViewRepoId] = React.useState<string | null>(null)
	const viewRepo = (repositories || []).find((r) => r.id === viewRepoId) || null
	const isViewConnected = React.useMemo(
		() => (viewRepo ? isRepoConnected(viewRepo.path, doesHostHaveMountedShares, disks) : false),
		[viewRepo, doesHostHaveMountedShares, disks],
	)
	const repoSizeQ = useRepositorySize(viewRepoId || undefined, {enabled: isViewConnected})

	// Fetch backups for the selected repository
	const {data: backupsUnsorted, isLoading: isLoadingBackups} = useRepositoryBackups(viewRepoId || undefined, {
		enabled: isViewConnected && !!viewRepoId,
		staleTime: 15_000,
	})

	// Sort backups from latest to oldest
	const backups = React.useMemo(
		() => (backupsUnsorted ? sortBackupsByTimeDesc(backupsUnsorted as any[]) : undefined),
		[backupsUnsorted],
	)

	// Backup progress for disabling buttons and showing inline progress
	const backupProgressQ = useBackupProgress(1000)
	const backupProgressByRepo = React.useMemo(() => {
		const map = new Map<string, number>()
		for (const p of backupProgressQ.data || []) map.set(p.repositoryId, p.percent)
		return map
	}, [backupProgressQ.data])

	const goToSetupNas = React.useCallback(
		() => navigate(`/settings/backups/setup?backups-setup-tab=${NETWORK_STORAGE_PATH.slice(1).toLowerCase()}`),
		[navigate],
	)
	const goToSetupExternal = React.useCallback(
		() => navigate(`/settings/backups/setup?backups-setup-tab=${EXTERNAL_STORAGE_PATH.slice(1).toLowerCase()}`),
		[navigate],
	)
	const goToSetupUmbrelPrivateCloud = React.useCallback(
		() => navigate(`/settings/backups/setup?backups-setup-tab=umbrel-private-cloud`),
		[navigate],
	)

	return (
		<div className='flex h-full flex-col gap-4'>
			<div>
				<ImmersiveDialogTitle asChild>
					<h2 className='text-24 font-medium text-white'>{t('backups')}</h2>
				</ImmersiveDialogTitle>
			</div>
			<ImmersiveDialogSeparator />

			{!viewRepo ? (
				<>
					<span className='mb-4 text-13 text-white/60'>{t('backups.schedule-description')}</span>
					{/* Where backups go and what they leave out: three lists, each ending in the way to add to it */}
					<div className='flex flex-col gap-6'>
						<LocationsSection
							repositories={repositories || []}
							isLoadingRepositories={isLoadingRepositories}
							doesHostHaveMountedShares={doesHostHaveMountedShares}
							disks={disks}
							isCheckingConnections={isLoadingShares || isLoadingExternalStorage}
							backupProgressByRepo={backupProgressByRepo}
							onViewRepo={setViewRepoId}
							onAddNas={goToSetupNas}
							onAddExternal={goToSetupExternal}
							onAddUmbrelPrivateCloud={goToSetupUmbrelPrivateCloud}
						/>

						{/* Global Backups Exclusions */}
						<BackupsExclusions />
					</div>
				</>
			) : (
				<RepositoryDetails
					repo={viewRepo as any}
					isConnected={isViewConnected}
					sizeUsed={repoSizeQ.data?.used}
					sizeAvailable={repoSizeQ.data?.available}
					inProgressPercent={viewRepoId ? backupProgressByRepo.get(viewRepoId) : undefined}
					backups={backups}
					isLoadingBackups={isLoadingBackups}
					onBack={() => setViewRepoId(null)}
					onForget={() => viewRepoId && forgetRepository(viewRepoId)}
					isForgettingRepository={isForgettingRepository}
				/>
			)}
		</div>
	)
}

// SUB COMPONENTS

// Green/red dot to indicate device connectivity
function ConnectivityDot({connected}: {connected: boolean}) {
	const solidCentre = connected ? '#299E16' : '#DF1F1F'
	const lighterRadius = connected ? '#299E163D' : '#DF1F1F3D'
	return (
		<div className='grid size-3 place-items-center rounded-full' style={{backgroundColor: lighterRadius}}>
			<div className='size-1.5 rounded-full' style={{backgroundColor: solidCentre}} />
		</div>
	)
}

// Indicator for in-progress backups
function CircularProgress({percent, className}: {percent: number; className?: string}) {
	const p = Math.max(0, Math.min(100, percent || 0))
	const radius = 7
	const circumference = 2 * Math.PI * radius
	const dashoffset = circumference - (p / 100) * circumference
	return (
		<svg viewBox='0 0 16 16' className={className} role='img' aria-label={`${Math.floor(p)}%`}>
			<circle cx='8' cy='8' r={radius} stroke='currentColor' strokeWidth='2' fill='none' opacity='0.2' />
			<circle
				cx='8'
				cy='8'
				r={radius}
				stroke='currentColor'
				strokeWidth='2'
				fill='none'
				strokeDasharray={circumference}
				strokeDashoffset={dashoffset}
				transform='rotate(-90 8 8)'
			/>
		</svg>
	)
}

function InlineBackupProgress({percent}: {percent: number}) {
	const {t} = useTranslation()
	return (
		<div className='flex items-center gap-2 text-sm'>
			<CircularProgress percent={percent} className='size-4' />
			<div>{t('backups-configure.in-progress')}</div>
			<div className='tabular-nums'>{Math.floor(percent)}%</div>
		</div>
	)
}

function BackupNowButton({repoId, hidden}: {repoId: string; hidden: boolean}) {
	const {t} = useTranslation()
	const {triggerBackup, isPending} = useTriggerBackupForRepo(repoId)

	if (hidden) return null

	return (
		<Button size='sm' variant='default' disabled={isPending} className='shrink-0' onClick={triggerBackup}>
			<span className={isPending ? 'opacity-0' : 'opacity-100'}>{t('backups-configure.back-up-now')}</span>
			{isPending && <Loader2 className='absolute h-4 w-4 animate-spin' />}
		</Button>
	)
}

// Section for showing all backup repositories
function LocationsSection({
	repositories,
	isLoadingRepositories,
	doesHostHaveMountedShares,
	disks,
	isCheckingConnections,
	backupProgressByRepo,
	onViewRepo,
	onAddNas,
	onAddExternal,
	onAddUmbrelPrivateCloud,
}: {
	repositories: Array<{id: string; path: string; lastBackup?: any}>
	isLoadingRepositories: boolean
	doesHostHaveMountedShares: (rootPath: string) => boolean
	disks: any[] | undefined
	isCheckingConnections: boolean
	backupProgressByRepo: Map<string, number>
	onViewRepo: (id: string) => void
	onAddNas: () => void
	onAddExternal: () => void
	onAddUmbrelPrivateCloud: () => void
}) {
	const {t} = useTranslation()
	const isSmallMobile = useIsSmallMobile()
	const [lang] = useLanguage()
	const describeBackupLocation = useDescribeBackupLocation()
	const hasLocations = repositories.length > 0
	return (
		<section className='flex flex-col gap-3'>
			{/* The heading the lists of what is left out carry, further down */}
			<PickListHeading title={t('backups-configure.locations')} />
			{/* The locations, and as the card's last row the way to add another, as in
			    those lists. With none yet, the card says what that means. */}
			<PickList
				note={!hasLocations && !isLoadingRepositories ? t('backups-configure.not-backed-up-yet') : undefined}
				add={
					<AddLocation
						alignedWithLocations={hasLocations}
						onAddNas={onAddNas}
						onAddExternal={onAddExternal}
						onAddUmbrelPrivateCloud={onAddUmbrelPrivateCloud}
					/>
				}
			>
				{repositories.map((repo) => {
					const deviceName = describeBackupLocation(repo.path).name
					const isConnected = isRepoConnected(repo.path, doesHostHaveMountedShares, disks)
					return (
						<div className='flex items-center gap-2 border-b border-white/6 p-3' key={repo.id}>
							<ConnectivityDot connected={isConnected} />
							<BackupDeviceIcon path={repo.path} connected={isConnected} className='size-8 opacity-90' />
							<div className='min-w-0 flex-1'>
								<span className='block truncate text-sm font-medium'>{deviceName}</span>
								{!isConnected ? (
									// Says so in words, not just with the red dot, once the drives and shares have loaded
									!isCheckingConnections && (
										<span className='block truncate text-11 text-white/40'>{t('backups-configure.not-connected')}</span>
									)
								) : repo.lastBackup ? (
									<span className='block truncate text-11 text-white/40'>
										{backupProgressByRepo.has(repo.id)
											? t('backups-configure.backing-up-now')
											: `${t('backups-configure.last-backup')}: ${formatFilesystemDate(Number(repo.lastBackup), lang)}`}
									</span>
								) : null}
							</div>
							<div className='flex items-center gap-2'>
								{!isSmallMobile && backupProgressByRepo.has(repo.id) ? (
									<InlineBackupProgress percent={backupProgressByRepo.get(repo.id) || 0} />
								) : null}
								{!isSmallMobile && (
									// A location that isn't connected can't be backed up to, as in its details
									<BackupNowButton repoId={repo.id} hidden={!isConnected || backupProgressByRepo.has(repo.id)} />
								)}
								<Button size='sm' variant='default' className='shrink-0' onClick={() => onViewRepo(repo.id)}>
									{t('backups-configure.view')}
								</Button>
							</div>
						</div>
					)
				})}
			</PickList>
		</section>
	)
}

// The list's last row, and the menu it opens: the three kinds of place a backup can
// go, each drawn as the location it would become, with its icon and a line about it
function AddLocation({
	alignedWithLocations,
	onAddNas,
	onAddExternal,
	onAddUmbrelPrivateCloud,
}: {
	/** Stands the plus under the locations' icons and the label under their names */
	alignedWithLocations: boolean
	onAddNas: () => void
	onAddExternal: () => void
	onAddUmbrelPrivateCloud: () => void
}) {
	const {t} = useTranslation()
	const [open, setOpen] = React.useState(false)
	// The row is as wide as the page, and on a phone a finger that lands on it is as
	// likely to be scrolling as tapping. A mouse opens the menu as it presses, as menus
	// do; a finger or a pen opens it with the tap that follows, which a scroll never is.
	const touched = React.useRef(false)

	// Fetched ahead of the first open, so the menu arrives with its icons in it
	React.useEffect(() => {
		for (const src of [nasIcon, umbrelDeviceIcon, externalStorageIcon, umbrelPrivateCloudIcon]) new Image().src = src
	}, [])

	const kinds = [
		{
			id: 'nas',
			// Either of the two it may turn out to be
			icon: (
				<span className='relative block size-8'>
					<img src={nasIcon} alt='' draggable={false} className='absolute top-0 right-0 size-[22px]' />
					<img
						src={umbrelDeviceIcon}
						alt=''
						draggable={false}
						className='absolute bottom-0 left-0 size-6 drop-shadow-[0_1px_3px_rgb(0_0_0/0.45)]'
					/>
				</span>
			),
			title: t('backups-setup-umbrel-or-nas'),
			description: t('backups-setup-nas-or-umbrel-description'),
			onSelect: onAddNas,
		},
		{
			id: 'external',
			icon: <img src={externalStorageIcon} alt='' draggable={false} className='size-8 object-contain' />,
			title: t('external-drive'),
			description: t('backups-setup-external-description'),
			onSelect: onAddExternal,
		},
		{
			id: 'umbrel-private-cloud',
			icon: <img src={umbrelPrivateCloudIcon} alt='' draggable={false} className='size-8 object-contain' />,
			title: t('backups-setup-umbrel-private-cloud'),
			// Not open to everyone yet, which is said before the choice and not after it
			tag: t('backups-setup-umbrel-private-cloud-subtitle'),
			description: t('backups-setup-umbrel-private-cloud-description'),
			onSelect: onAddUmbrelPrivateCloud,
		},
	]

	return (
		<DropdownMenu open={open} onOpenChange={setOpen}>
			<DropdownMenuTrigger
				asChild
				onPointerDown={(event) => {
					touched.current = event.pointerType !== 'mouse'
					if (touched.current) event.preventDefault()
				}}
				onClick={() => {
					if (touched.current) setOpen((wasOpen) => !wasOpen)
					touched.current = false
				}}
				// A touch that turned into a scroll leaves no tap behind it to wait for
				onPointerCancel={() => (touched.current = false)}
				onKeyDown={() => (touched.current = false)}
			>
				<PickListAdd
					className={cn(
						'data-[state=open]:bg-white/6 data-[state=open]:text-white',
						// The plus where the locations' icons are, the label where their names are
						alignedWithLocations && 'h-14 gap-2 pl-8 [&>span:first-child]:size-8',
					)}
				>
					{t('backups-configure.add-a-backup-location')}
				</PickListAdd>
			</DropdownMenuTrigger>
			{/* Opens with its icons under the locations' icons and its names under their
			    names, so that the list reads on into it. Never wider than what is left of
			    the card: on a phone a long line wraps inside it. */}
			<DropdownMenuContent
				align='start'
				alignOffset={alignedWithLocations ? 16 : 0}
				className='max-w-[calc(var(--radix-dropdown-menu-trigger-width)-var(--inset))] min-w-[min(280px,calc(var(--radix-dropdown-menu-trigger-width)-var(--inset)))]'
				style={{'--inset': alignedWithLocations ? '16px' : '0px'} as React.CSSProperties}
			>
				{kinds.map((kind) => (
					<DropdownMenuItem
						key={kind.id}
						// With no locations to line up with, its icons centre on the plus instead
						className={cn('items-center gap-2 py-2.5', !alignedWithLocations && 'pl-2')}
						onSelect={kind.onSelect}
					>
						<span className='shrink-0' aria-hidden='true'>
							{kind.icon}
						</span>
						<span className='flex min-w-0 flex-col gap-0.5'>
							{/* Where the two don't fit on a line, the tag goes under the name whole */}
							<span className='flex flex-wrap items-center gap-x-2 gap-y-1'>
								<span className='text-14 font-medium -tracking-2'>{kind.title}</span>
								{kind.tag && (
									<span className='shrink-0 rounded-full bg-white/10 px-1.5 py-0.5 text-[10px] leading-none font-medium tracking-normal whitespace-nowrap text-white/60 contrast-more:text-white/90'>
										{kind.tag}
									</span>
								)}
							</span>
							<span className='text-12 leading-snug font-normal tracking-normal text-white/50 contrast-more:text-white/80'>
								{kind.description}
							</span>
						</span>
					</DropdownMenuItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

// View details for a single backup repository when user clicks "View"
function RepositoryDetails({
	repo,
	isConnected,
	sizeUsed,
	sizeAvailable,
	inProgressPercent,
	backups,
	isLoadingBackups,
	onBack,
	onForget,
	isForgettingRepository,
}: {
	repo: {id: string; path: string; lastBackup?: any}
	isConnected: boolean
	sizeUsed?: number
	sizeAvailable?: number
	inProgressPercent?: number
	backups?: Array<{id: string; time: number; size: number}>
	isLoadingBackups: boolean
	onBack: () => void
	onForget: () => void
	isForgettingRepository: boolean
}) {
	const {t} = useTranslation()
	const [lang] = useLanguage()
	const [confirmRemoveOpen, setConfirmRemoveOpen] = React.useState(false)
	const [showAllBackups, setShowAllBackups] = React.useState(false)

	const describeBackupLocation = useDescribeBackupLocation()
	const location = describeBackupLocation(repo.path)
	return (
		<div className='space-y-4'>
			<div className='flex items-center gap-2'>
				<span
					role='button'
					tabIndex={0}
					onClick={onBack}
					onKeyDown={(e) => {
						if (e.key === 'Enter' || e.key === ' ') {
							e.preventDefault()
							onBack()
						}
					}}
					aria-label={t('back')}
					className='inline-flex h-6 w-6 items-center justify-center text-white'
				>
					<ArrowLeft className='h-4 w-4' />
				</span>
				<BackupDeviceIcon path={repo.path} className='h-5 w-5 opacity-90' />
				<span className='text-15 font-medium'>{location.name}</span>
			</div>
			<div className='divide-y divide-white/6 rounded-12 bg-white/5'>
				{/* Connection row */}
				<div className='flex items-center justify-between p-3 text-sm'>
					<div className='text-white/60'>{t('backups-configure.connection')}</div>
					<div className='flex items-center justify-end gap-2'>
						<ConnectivityDot connected={isConnected} />
						<div className='text-right'>
							{isConnected ? t('backups-configure.connected') : t('backups-configure.not-connected')}
						</div>
					</div>
				</div>
				<div className='flex items-center justify-between gap-3 p-3 text-sm'>
					<div className='shrink-0 text-white/60'>{t('backups-configure.path')}</div>
					<FadeScroller
						direction='x'
						className='umbrel-hide-scrollbar min-w-0 overflow-x-auto text-right whitespace-nowrap'
					>
						{location.path}
					</FadeScroller>
				</div>
				<div className='flex items-center justify-between p-3 text-sm'>
					<div className='text-white/60'>{t('backups-configure.last-backup')}</div>
					<div className='text-right'>
						{repo.lastBackup
							? formatFilesystemDate(Number(repo.lastBackup), lang)
							: t('backups-restore.no-backups-yet')}
					</div>
				</div>
				<div className='flex items-center justify-between p-3 text-sm'>
					<div className='text-white/60'>{t('backups-configure.status')}</div>
					<div className='flex items-center justify-end gap-2 text-right'>
						{typeof inProgressPercent === 'number' ? (
							<InlineBackupProgress percent={inProgressPercent} />
						) : (
							<div>{t('backups-configure.awaiting-next-backup')}</div>
						)}
					</div>
				</div>
				<div className='flex items-center justify-between p-3 text-sm'>
					<div className='text-white/60'>{t('backups-configure.used')}</div>
					<div className='flex items-center justify-end text-right'>
						{isConnected ? (
							sizeUsed !== undefined ? (
								formatFilesystemSize(sizeUsed)
							) : (
								<Loader2 className='size-4 animate-spin text-white/60' aria-label={t('loading')} />
							)
						) : (
							'—'
						)}
					</div>
				</div>
				<div className='flex items-center justify-between p-3 text-sm'>
					<div className='text-white/60'>{t('backups-configure.available')}</div>
					<div className='flex items-center justify-end text-right'>
						{isConnected ? (
							sizeAvailable !== undefined ? (
								formatFilesystemSize(sizeAvailable)
							) : (
								<Loader2 className='size-4 animate-spin text-white/60' aria-label={t('loading')} />
							)
						) : (
							'—'
						)}
					</div>
				</div>
				<button
					type='button'
					className={`flex w-full items-center justify-between p-3 text-left text-sm outline-hidden transition-colors focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset ${
						isLoadingBackups || (backups?.length || 0) === 0
							? ''
							: `hover:bg-white/5 ${!showAllBackups ? 'rounded-b-12' : ''}`
					}`}
					disabled={isLoadingBackups || (backups?.length || 0) === 0}
					aria-expanded={showAllBackups}
					onClick={() => setShowAllBackups(!showAllBackups)}
				>
					<div className='text-white/60'>{t('backups-configure.total-backups')}</div>
					<div className='flex items-center gap-2'>
						<div className='text-right'>
							{isLoadingBackups ? (
								<Loader2 className='size-4 animate-spin text-white/60' aria-label={t('loading')} />
							) : (
								backups?.length || 0
							)}
						</div>
						{!isLoadingBackups && (backups?.length || 0) > 0 && (
							<ChevronRight
								className={`size-4 transition-transform duration-200 ${showAllBackups ? 'rotate-90' : ''}`}
							/>
						)}
					</div>
				</button>
				<AnimatePresence initial={false}>
					{showAllBackups && (
						<motion.div
							initial={{height: 0, opacity: 0}}
							animate={{height: 'auto', opacity: 1}}
							exit={{height: 0, opacity: 0}}
							transition={{duration: 0.3, ease: [0.4, 0.0, 0.2, 1]}}
							className='overflow-hidden border-t border-white/6'
						>
							<BackupsList backups={backups} isLoading={isLoadingBackups} />
						</motion.div>
					)}
				</AnimatePresence>
			</div>

			<div className='flex justify-end gap-2'>
				<BackupNowButton repoId={repo.id} hidden={!isConnected || typeof inProgressPercent === 'number'} />
				<Button
					size='sm'
					variant='destructive'
					disabled={isForgettingRepository}
					onClick={() => setConfirmRemoveOpen(true)}
				>
					<span className={isForgettingRepository ? 'opacity-0' : 'opacity-100'}>
						{t('backups-configure.remove-backup-location')}
					</span>
					{isForgettingRepository && <Loader2 className='absolute h-4 w-4 animate-spin' />}
				</Button>
			</div>

			{/* Confirm remove dialog */}
			<AlertDialog open={confirmRemoveOpen} onOpenChange={setConfirmRemoveOpen}>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t('backups-configure.remove-backup-location-confirmation')}</AlertDialogTitle>
						<AlertDialogDescription>
							{t('backups-configure.remove-backup-location-confirmation-description', {device: location.name})}
						</AlertDialogDescription>
					</AlertDialogHeader>
					<AlertDialogFooter>
						<AlertDialogAction
							variant='destructive'
							onClick={() => {
								onForget()
								setConfirmRemoveOpen(false)
							}}
						>
							{t('backups-configure.remove-backup-location')}
						</AlertDialogAction>
						<AlertDialogCancel>{t('cancel')}</AlertDialogCancel>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</div>
	)
}

// Scrollable list of backups
function BackupsList({
	backups,
	isLoading,
}: {
	backups?: Array<{id: string; time: number; size: number}>
	isLoading: boolean
}) {
	const {t} = useTranslation()
	const [lang] = useLanguage()

	if (isLoading) {
		return (
			<div className='flex items-center justify-center p-4'>
				<Loader2 className='size-4 animate-spin text-white/60' aria-label={t('loading')} />
			</div>
		)
	}

	if (!backups || backups.length === 0) {
		return <div className='p-3 text-center text-sm text-white/40'>{t('backups-restore.no-backups-found')}</div>
	}

	// Show max 5 backups with scroll
	return (
		<div className='max-h-[200px] overflow-y-auto'>
			<div className='divide-y divide-white/6'>
				{backups.map((backup, index) => {
					const id = backup.id ?? ''
					const when = backup.time
					const date = when ? new Date(when) : null
					const dateLabel = date ? formatFilesystemDate(when, lang) : t('backups-restore.unknown-date')
					const size = backup.size
					const sizeTxt = typeof size === 'number' ? formatFilesystemSize(size) : ''

					const isLatest = index === 0

					return (
						<div key={id || Math.random()} className='flex items-center justify-between p-3 text-sm'>
							<div className='flex items-center gap-2'>
								<div className='text-white/60'>{dateLabel}</div>
								{isLatest && (
									<span className='rounded-full bg-green-500/20 px-2 text-[8px] font-medium tracking-wider text-green-500 uppercase'>
										{t('backups-restore.latest')}
									</span>
								)}
							</div>
							<div className='text-right text-white/90'>{sizeTxt || '—'}</div>
						</div>
					)
				})}
			</div>
		</div>
	)
}
