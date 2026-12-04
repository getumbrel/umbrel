import {AnimatePresence, motion} from 'motion/react'
import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbAlertTriangle} from 'react-icons/tb'

import {Dialog, DialogHeader, DialogScrollableContent, DialogTitle} from '@/components/ui/dialog'
import {Drawer, DrawerContent, DrawerHeader, DrawerScroller, DrawerTitle} from '@/components/ui/drawer'
import {listClass} from '@/components/ui/list'
import {PickList, PickListAdd, PickListHeading, PickListRow} from '@/components/ui/pick-list'
import {Switch} from '@/components/ui/switch'
import {HomeIcon} from '@/features/files/assets/home-icon'
import {ChangeSmbPassword} from '@/features/files/components/dialogs/share-info-dialog/change-smb-password'
import {PlatformInstructions} from '@/features/files/components/dialogs/share-info-dialog/platform-instructions'
import {
	getDefaultPlatform,
	Platform,
	PlatformSelector,
} from '@/features/files/components/dialogs/share-info-dialog/platform-selector'
import {MiniBrowser} from '@/features/files/components/mini-browser'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {FolderIcon} from '@/features/files/components/shared/file-item-icon/folder-icon'
import {FolderTrail, useFolderTrail} from '@/features/files/components/shared/folder-trail'
import {EXTERNAL_STORAGE_PATH} from '@/features/files/constants'
import {useHomeDirectoryName} from '@/features/files/hooks/use-home-directory-name'
import {useHomePath} from '@/features/files/hooks/use-home-path'
import {useShares} from '@/features/files/hooks/use-shares'
import {getShareUnavailableReason} from '@/features/files/utils/get-share-unavailable-reason'
import {useIsPhone} from '@/hooks/use-is-mobile'
import {useSettingsDialogProps} from '@/routes/settings/_components/shared'
import {trpcReact} from '@/trpc/trpc'
import {tw} from '@/utils/tw'

export default function FileSharingDrawerOrDialog() {
	const {t} = useTranslation()
	const title = t('settings.file-sharing')
	const dialogProps = useSettingsDialogProps()
	const isPhone = useIsPhone()
	const homeDirectoryName = useHomeDirectoryName()
	// The account's home root: /Home for the owner, /Users/<slug> for members
	const homePath = useHomePath()
	const folderTrail = useFolderTrail()

	const {
		shares,
		isLoadingShares,
		isHomeShared,
		sharePassword,
		isLoadingSharesPassword,
		addShare,
		removeShare,
		isAddingShare,
		isRemovingShare,
	} = useShares()

	const {data: user} = trpcReact.user.get.useQuery()
	const isOwner = user?.role === 'owner'

	// Query disks directly (can't use useExternalStorage — it depends on files-specific context).
	// Owner-only: the procedure is owner-gated, and members can never have external shares.
	const {data: disks} = trpcReact.files.externalDevices.useQuery(undefined, {enabled: isOwner})

	const isEnabled = (shares?.length ?? 0) > 0
	const isBusy = isAddingShare || isRemovingShare
	const isLoading = isLoadingShares || isBusy

	const [selectedPlatform, setSelectedPlatform] = useState<Platform | undefined>(getDefaultPlatform)
	const [isAddFolderOpen, setAddFolderOpen] = useState(false)

	// Once a folder has been taken off the list here, the list stays up, even empty:
	// going back to the first-run choice under the pointer would read as a reset
	const [removedHere, setRemovedHere] = useState(false)

	const homeShared = isHomeShared() ?? false

	// Individual shares (non-Home)
	const individualShares = shares?.filter((share) => share.path !== homePath) ?? []

	// Show the first-run choice screen when nothing is shared and nothing was just removed
	const showChoiceScreen = !isEnabled && !removedHere && !isLoadingShares

	// Derive name/sharename for platform instructions from the primary share
	const primaryShare = shares?.find((s) => s.path === homePath) ?? shares?.[0]
	const primaryName = primaryShare?.name ?? homeDirectoryName
	const primarySharename = primaryShare?.sharename

	// Home toggle handler
	const handleHomeToggle = async (checked: boolean) => {
		if (checked) {
			await addShare({path: homePath})
		} else {
			await removeShare({path: homePath})
		}
	}

	const handleRemoveShare = async (path: string) => {
		setRemovedHere(true)
		await removeShare({path})
	}

	const smbUrl =
		selectedPlatform?.id === 'windows' ? `\\\\${window.location.hostname}` : `smb://${window.location.hostname}/`
	const username = user?.sambaUsername ?? ''
	const password = isLoadingSharesPassword ? '…' : sharePassword || ''

	// --- First-run choice screen ---
	const choiceScreen = (
		<div className='flex flex-col gap-y-4'>
			<p className='px-1 text-13 -tracking-2 text-white/50'>{t('settings.file-sharing.choice-subtitle')}</p>
			<h4 className='px-1 text-14 font-semibold -tracking-2'>{t('settings.file-sharing.choice-heading')}</h4>
			<div className='grid grid-cols-2 gap-3'>
				<button
					className='flex flex-col items-center gap-3 rounded-12 bg-white/6 px-4 py-6 text-center transition-colors hover:bg-white/10 active:bg-white/8'
					onClick={() => addShare({path: homePath})}
					disabled={isBusy}
				>
					<HomeIcon className='h-10 w-10' />
					<div>
						<h4 className='text-13 leading-tight font-semibold md:text-14'>
							{t('settings.file-sharing.choice-entire-title')}
						</h4>
						<p className='mt-1 text-12 leading-tight text-white/40'>
							{t('settings.file-sharing.choice-entire-description')}
						</p>
					</div>
				</button>
				<button
					className='flex flex-col items-center gap-3 rounded-12 bg-white/6 px-4 py-6 text-center transition-colors hover:bg-white/10 active:bg-white/8'
					onClick={() => setAddFolderOpen(true)}
					disabled={isBusy}
				>
					<FolderIcon className='h-10 w-10' />
					<div>
						<h4 className='text-13 leading-tight font-semibold md:text-14'>
							{t('settings.file-sharing.choice-specific-title')}
						</h4>
						<p className='mt-1 text-12 leading-tight text-white/40'>
							{t('settings.file-sharing.choice-specific-description')}
						</p>
					</div>
				</button>
			</div>
		</div>
	)

	// --- Active sharing screen ---
	const activeScreen = (
		<div className='flex flex-col gap-y-6'>
			{/* Share entire Umbrel */}
			<div className={listClass}>
				<label className={listItemClass}>
					<FileItemIcon
						item={{name: 'Home', path: homePath, type: 'directory', modified: 0, size: 0, operations: []}}
						className='h-8 w-8 shrink-0'
					/>
					<div className='min-w-0 flex-1'>
						<h4 className='text-14 leading-tight font-medium'>{t('settings.file-sharing.share-entire-home-dir')}</h4>
						<p className='mt-[1px] text-12 leading-tight text-white/40'>
							{t('settings.file-sharing.share-entire-home-dir-description', {homeDirectoryName})}
						</p>
					</div>
					<Switch
						checked={homeShared}
						onCheckedChange={handleHomeToggle}
						disabled={isLoading}
						className={isBusy ? 'umbrel-pulse' : undefined}
					/>
				</label>
			</div>

			{/* Individual shared folders — hidden when home is shared and no individual shares */}
			{!(homeShared && individualShares.length === 0 && !removedHere) && (
				<section className='flex flex-col gap-3'>
					<PickListHeading
						title={t('settings.file-sharing.shared-folders')}
						description={
							homeShared
								? t('settings.file-sharing.home-shared-note', {homeDirectoryName})
								: t('settings.file-sharing.shared-folders-description')
						}
					/>
					<PickList
						add={
							<PickListAdd onClick={() => setAddFolderOpen(true)} disabled={isLoading}>
								{t('settings.file-sharing.share-folder')}
							</PickListAdd>
						}
					>
						{individualShares.map((share) => {
							const unavailableReason = getShareUnavailableReason(share, disks)
							const segments = folderTrail(share.path)
							const folderName = segments.at(-1) ?? share.name
							return (
								<PickListRow
									key={share.path}
									icon={
										<FileItemIcon
											item={{
												name: share.name,
												path: share.path,
												type: 'directory',
												modified: 0,
												size: 0,
												operations: [],
											}}
											className='size-6'
										/>
									}
									// Dimmed while it can't be reached, which the line under its name gives the reason for
									dimmed={!!unavailableReason}
									// Two folders of one name are told apart on the network by a number after
									// the second's. Where a folder isn't shared under its own name, the name
									// other devices see is given too.
									trailing={
										share.name !== folderName && (
											<span className='max-w-[40%] shrink-0 truncate text-12 text-white/40 contrast-more:text-white/70'>
												{t('settings.file-sharing.shared-as', {name: share.name})}
											</span>
										)
									}
									onRemove={() => handleRemoveShare(share.path)}
									removeLabel={t('settings.file-sharing.stop-sharing', {name: folderName})}
									removeDisabled={isLoading}
								>
									<div className='min-w-0 flex-1'>
										<FolderTrail segments={segments} />
										{unavailableReason && (
											<div className='mt-0.5 flex items-center gap-1 text-[#F5A623]'>
												<TbAlertTriangle className='size-3 shrink-0' />
												<span className='truncate text-11'>
													{unavailableReason === 'drive-disconnected'
														? t('files-share.unavailable-drive-disconnected')
														: t('files-share.unavailable-folder-not-found')}
												</span>
											</div>
										)}
									</div>
								</PickListRow>
							)
						})}
					</PickList>
				</section>
			)}

			{/* Connection instructions */}
			<AnimatePresence>
				{isEnabled && (
					<motion.div
						initial={{height: 0, opacity: 0}}
						animate={{height: 'auto', opacity: 1}}
						exit={{height: 0, opacity: 0}}
						transition={{duration: 0.3}}
						className='overflow-hidden'
					>
						{/* Gradient divider */}
						<div
							className='my-2 h-[1px] w-full'
							style={{
								background:
									'radial-gradient(50% 50% at 50% 50%, rgba(255, 255, 255, 0.5) 0%, rgba(255, 255, 255, 0) 100%)',
							}}
						/>
						<div className='flex flex-col gap-4 pt-2'>
							<PlatformSelector selectedPlatform={selectedPlatform} onPlatformChange={setSelectedPlatform} />
							<PlatformInstructions
								platform={selectedPlatform}
								smbUrl={smbUrl}
								username={username}
								password={password}
								name={primaryName}
								sharename={primarySharename}
							/>
							<ChangeSmbPassword toastArea='settings' />
						</div>
					</motion.div>
				)}
			</AnimatePresence>
		</div>
	)

	// MiniBrowser with Home and External as expandable roots.
	// Home auto-expands via onOpenPath so users see their folders immediately.
	// The /External root itself is not selectable (selectableFilter), but its partitions are.
	const addFolderBrowser = (
		<MiniBrowser
			open={isAddFolderOpen}
			onOpenChange={setAddFolderOpen}
			rootPath={homePath}
			rootPaths={isOwner ? [homePath, EXTERNAL_STORAGE_PATH] : [homePath]}
			onOpenPath={homePath}
			preselectOnOpen={false}
			title={t('settings.file-sharing.add-folder-title')}
			selectionMode='folders'
			disabledPaths={shares?.map((s) => s.path)}
			selectableFilter={(entry) => entry.path !== EXTERNAL_STORAGE_PATH}
			onSelect={(path) => {
				addShare({path})
				setAddFolderOpen(false)
			}}
		/>
	)

	const content = (
		<>
			{showChoiceScreen ? choiceScreen : activeScreen}
			{addFolderBrowser}
		</>
	)

	if (isPhone) {
		return (
			<Drawer {...dialogProps}>
				<DrawerContent fullHeight>
					<DrawerHeader>
						<DrawerTitle>{title}</DrawerTitle>
					</DrawerHeader>
					<DrawerScroller fade={false}>{content}</DrawerScroller>
				</DrawerContent>
			</Drawer>
		)
	}

	return (
		<Dialog {...dialogProps}>
			<DialogScrollableContent fade={false}>
				<div className='space-y-3 px-5 py-6'>
					<DialogHeader>
						<DialogTitle>{title}</DialogTitle>
					</DialogHeader>
					{content}
				</div>
			</DialogScrollableContent>
		</Dialog>
	)
}

const listItemClass = tw`flex items-center gap-3 px-3 py-2.5 text-14 font-medium -tracking-3`
