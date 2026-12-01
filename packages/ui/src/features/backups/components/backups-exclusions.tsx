// This is the "Exclude from Backups" section of the Backups Configure Wizard
// It renders and allows the selection/deselection of files, folders, and apps to be excluded from backups

import {ChevronDown} from 'lucide-react'
import {useMemo, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {AppIcon} from '@/components/app-icon'
import {Button} from '@/components/ui/button'
import {PickList, PickListAdd, PickListHeading, PickListName, PickListRow} from '@/components/ui/pick-list'
import {SearchablePicker} from '@/components/ui/searchable-picker'
import {toast} from '@/components/ui/toast'
import {useAppsAutoExcludedPaths} from '@/features/backups/hooks/use-apps-auto-excluded-paths'
import {useAppsBackupIgnoredSummary} from '@/features/backups/hooks/use-apps-backup-ignore'
import {useBackupIgnoredPaths} from '@/features/backups/hooks/use-backup-ignored-paths'
import {formatAppPathForDisplay} from '@/features/backups/utils/filepath-helpers'
import {MiniBrowser} from '@/features/files/components/mini-browser'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {FolderTrail, useFolderTrail} from '@/features/files/components/shared/folder-trail'
import {EXTERNAL_STORAGE_PATH, NETWORK_STORAGE_PATH} from '@/features/files/constants'
import {useListDirectory} from '@/features/files/hooks/use-list-directory'
import type {FileSystemItem} from '@/features/files/types'
import {formatFilesystemSize} from '@/features/files/utils/format-filesystem-size'
import {cn} from '@/lib/utils'
import {getAppStorageSourcePaths} from '@/modules/apps/app-storage'
import {useApps} from '@/providers/apps'
import {trpcReact, type UserApp} from '@/trpc/trpc'

// MAIN COMPONENT
export function BackupsExclusions() {
	const {t} = useTranslation()
	const {filteredIgnoredPaths, addIgnoredPath, removeIgnoredPath} = useBackupIgnoredPaths()

	const [isAddFolderOpen, setAddFolderOpen] = useState(false)

	// Apps
	const {userApps = [], isLoading: isLoadingApps} = useApps()
	const {isIgnoredByAppId, ignore, unignore, isLoading: isIgnoredLoading} = useAppsBackupIgnoredSummary()
	const {pathsByAppId, isLoading: isAutoExcludedLoading} = useAppsAutoExcludedPaths()
	const isLoadingAppExclusions = isLoadingApps || isIgnoredLoading || isAutoExcludedLoading

	// A change that didn't go through is said, as the list then stays as it was
	const failed = () => toast.error(t('backups-exclusions.failed'), {area: 'settings'})

	// Folders on external drives or network shares that apps keep data in.
	// Backups only cover /Home and app-data, so those folders sit outside every
	// backup: they surface in each affected app's 'Some data excluded' pill
	// below. Derived from the already cached apps list, no extra requests.
	const externalPathsByAppId = useMemo(() => {
		const isOutsideBackupCoverage = (path: string) =>
			path.startsWith(`${EXTERNAL_STORAGE_PATH}/`) || path.startsWith(`${NETWORK_STORAGE_PATH}/`)

		const byAppId = new Map<string, string[]>()
		for (const app of userApps || []) {
			const paths = getAppStorageSourcePaths(app).filter(isOutsideBackupCoverage)
			if (paths.length > 0) byAppId.set(app.id, paths)
		}
		return byAppId
	}, [userApps])

	// The app picker shows what excluding each app takes out of backups. That is
	// the app's size on disk only while all of its data is backed up: an app that
	// leaves some of its own paths out, or keeps its data on an external drive or
	// network share, is larger on disk than in backups, so it gets no size rather
	// than a misleading one. Measuring is best-effort and can take a while, so
	// the picker never waits for it.
	const diskUsageQ = trpcReact.system.diskUsage.useQuery(undefined, {retry: false})
	const usedByAppId = useMemo(() => new Map(diskUsageQ.data?.apps.map((app) => [app.id, app.used])), [diskUsageQ.data])
	const sizeInBackups = (app: UserApp) => {
		const used = usedByAppId.get(app.id)
		const isBackedUpInFull =
			!isAutoExcludedLoading && !pathsByAppId.get(app.id)?.length && !app.storage?.dataRoot?.location
		return used && isBackedUpInFull ? formatFilesystemSize(used) : undefined
	}

	// The list holds the apps left out whole, and the apps that leave out some of
	// their own data, which can be read but not changed
	const listedApps = isLoadingAppExclusions
		? []
		: (userApps ?? []).filter(
				(app) => isIgnoredByAppId.get(app.id) || pathsByAppId.get(app.id)?.length || externalPathsByAppId.has(app.id),
			)
	const appsToExclude = (userApps ?? []).filter((app) => !isIgnoredByAppId.get(app.id))

	return (
		<div className='flex flex-col gap-6'>
			{/* Files and folders */}
			<section className='flex flex-col gap-3'>
				<PickListHeading
					title={t('backups-exclusions.files-and-folders')}
					description={t('backups-exclusions.files-and-folders-description')}
				/>
				<PickList
					add={
						<PickListAdd onClick={() => setAddFolderOpen(true)}>
							{t('backups-exclusions.add-file-or-folder')}
						</PickListAdd>
					}
				>
					{filteredIgnoredPaths.map((path) => (
						<ExcludedPathRow key={path} path={path} onRemove={() => removeIgnoredPath(path).catch(failed)} />
					))}
				</PickList>
			</section>

			{/* Apps */}
			<section className='flex flex-col gap-3'>
				<PickListHeading
					title={t('backups-exclusions.excluded-apps')}
					description={t('backups-exclusions.excluded-apps-description')}
				/>
				<PickList
					add={
						<SearchablePicker
							align='start'
							placeholder={t('app-picker.search')}
							loading={isLoadingApps}
							emptyLabel={t('app-settings-list.no-apps')}
							items={appsToExclude.map((app) => ({
								value: app.id,
								label: app.name || app.id,
								detail: sizeInBackups(app),
								icon: <AppIcon size={24} src={app.icon} className='shrink-0 rounded-6' />,
							}))}
							onSelect={(appId) => ignore(appId).catch(failed)}
						>
							{/* Pulses while what is left out is still being asked for, in place of a line that would come and go */}
							<PickListAdd disabled={isLoadingAppExclusions} className={cn(isLoadingAppExclusions && 'umbrel-pulse')}>
								{t('backups-exclusions.add-app')}
							</PickListAdd>
						</SearchablePicker>
					}
				>
					{listedApps.map((app) => (
						<ExcludedAppRow
							key={app.id}
							app={app}
							onUnignore={() => unignore(app.id).catch(failed)}
							onIgnore={() => ignore(app.id).catch(failed)}
							paths={pathsByAppId.get(app.id) || []}
							externalPaths={externalPathsByAppId.get(app.id) || []}
							isIgnored={!!isIgnoredByAppId.get(app.id)}
						/>
					))}
				</PickList>
			</section>

			{/* MiniBrowser for adding excluded files and folders */}
			<MiniBrowser
				open={isAddFolderOpen}
				onOpenChange={setAddFolderOpen}
				rootPath={'/Home'}
				onOpenPath={'/Home'}
				preselectOnOpen={false}
				title={t('backups-exclusions.select-item-to-exclude')}
				// like the app picker, so it's clear what excluding an item takes out of backups
				showSizes
				// we allow selecting both files and folders
				selectionMode='files-and-folders'
				// what is already left out can't be left out twice
				disabledPaths={filteredIgnoredPaths}
				onSelect={(p) => {
					addIgnoredPath(p).catch(failed)
					setAddFolderOpen(false)
				}}
			/>
		</div>
	)
}

// SUB-COMPONENTS

function useFileItemForPath(path: string) {
	const name = useMemo(() => path.split('/').filter(Boolean).pop() || '', [path])
	const parent = useMemo(() => {
		const parts = path.split('/').filter(Boolean)
		return '/' + parts.slice(0, -1).join('/')
	}, [path])
	const {listing} = useListDirectory(parent || '/')
	const found = (listing?.items || []).find((f: any) => f?.name === name) as FileSystemItem | undefined
	return found
}

// A file or folder left out of backups: its own icon, and the way down to it from Home
function ExcludedPathRow({path, onRemove}: {path: string; onRemove: () => void}) {
	const {t} = useTranslation()
	const folderTrail = useFolderTrail()
	const found = useFileItemForPath(path)
	const segments = folderTrail(path)
	const name = segments.at(-1) ?? path
	const item: FileSystemItem = found || {
		path,
		name,
		type: '',
		modified: 0,
		size: 0,
		thumbnail: undefined,
		operations: [],
	}
	return (
		<PickListRow
			icon={<FileItemIcon item={item} className='size-6' />}
			onRemove={onRemove}
			removeLabel={t('backups-exclusions.stop-excluding-name', {name})}
		>
			<FolderTrail segments={segments} />
		</PickListRow>
	)
}

// A path an app leaves out by itself, inside that app's details
function AppPathRow({path}: {path: string}) {
	const folderTrail = useFolderTrail()
	const found = useFileItemForPath(path)
	const segments = folderTrail(path)
	const name = segments.at(-1) ?? path
	const item: FileSystemItem = found || {
		path,
		name,
		type: '',
		modified: 0,
		size: 0,
		thumbnail: undefined,
		operations: [],
	}
	return (
		<div className='flex items-center gap-2 px-1 py-1'>
			<FileItemIcon item={item} className='size-6 shrink-0' />
			<FolderTrail segments={segments} className='text-13' />
		</div>
	)
}

// An app in the list: left out whole, with a way to bring it back, or leaving out
// some of its own data, which opens to show what
function ExcludedAppRow({
	app,
	onUnignore,
	onIgnore,
	paths,
	externalPaths,
	isIgnored,
}: {
	app: {id: string; name?: string; icon?: string}
	onUnignore: () => void
	onIgnore: () => void
	paths: string[]
	externalPaths: string[]
	isIgnored: boolean
}) {
	const {t} = useTranslation()
	const [open, setOpen] = useState(false)
	const hasDefaultIgnores = paths.length > 0
	const hasExternalPaths = externalPaths.length > 0
	const hasExcludedData = hasDefaultIgnores || hasExternalPaths
	const name = app.name || app.id

	return (
		<PickListRow
			icon={<AppIcon size={24} src={app.icon} className='rounded-6' />}
			onRemove={isIgnored ? onUnignore : undefined}
			removeLabel={t('backups-exclusions.stop-excluding-name', {name})}
			trailing={
				!isIgnored &&
				hasExcludedData && (
					<button
						onClick={() => setOpen((v) => !v)}
						aria-expanded={open}
						className='flex shrink-0 items-center gap-1 rounded-full bg-white/10 py-0.5 pr-2 pl-2.5 text-12 whitespace-nowrap text-white/70 transition-colors hover:text-white'
						type='button'
					>
						{t('backups-exclusions.some-data-excluded')}
						<ChevronDown className={`size-3 transition-transform ${open ? 'rotate-180' : ''}`} />
					</button>
				)
			}
			below={
				!isIgnored &&
				open &&
				hasExcludedData && (
					<div className='mx-4 mb-3 space-y-1 rounded-8 bg-white/5 p-2'>
						{hasExternalPaths && (
							<>
								<div className='px-1 pt-1 text-11 font-semibold tracking-wide text-white/60 uppercase'>
									{t('backups-exclusions.group-external')}
								</div>
								<div className='px-1 text-12 text-white/40'>{t('backups-exclusions.group-external-note')}</div>
								{externalPaths.map((p: string) => (
									<AppPathRow key={p} path={p} />
								))}
							</>
						)}
						{hasDefaultIgnores && (
							<>
								<div className='px-1 pt-1 text-11 font-semibold tracking-wide text-white/60 uppercase'>
									{t('backups-exclusions.group-app')}
								</div>
								<div className='px-1 text-12 text-white/40'>{t('backups-exclusions.app-paths-explanation')}</div>
								{paths.map((p: string) => (
									<AppPathRow key={p} path={formatAppPathForDisplay(p)} />
								))}
							</>
						)}
						<div className='px-1 pt-1 pb-1'>
							<Button
								variant='destructive'
								size='sm'
								onClick={() => {
									onIgnore()
									setOpen(false)
								}}
							>
								{t('backups-exclusions.exclude-entire-app')}
							</Button>
						</div>
					</div>
				)
			}
		>
			<PickListName title={name}>{name}</PickListName>
		</PickListRow>
	)
}
