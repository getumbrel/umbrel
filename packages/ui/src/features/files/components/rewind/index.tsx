import * as DialogPrimitive from '@radix-ui/react-dialog'
import {animate, AnimatePresence, motion, useMotionValue, useReducedMotion} from 'motion/react'
import {useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbCheck} from 'react-icons/tb'
import {useSearchParams} from 'react-router-dom'

import {ChevronDown} from '@/components/chevron-down'
import {Dialog} from '@/components/ui/dialog'
import {DialogCloseButton} from '@/components/ui/dialog-close-button'
import {DropdownMenu, DropdownMenuContent, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {toast} from '@/components/ui/toast'
import {TooltipProvider} from '@/components/ui/tooltip'
import backupsIcon from '@/features/backups/assets/backups-icon.png'
import {useDescribeBackupLocation} from '@/features/backups/hooks/use-describe-backup-location'
import {isRepoConnected} from '@/features/backups/utils/backup-location-helpers'
import {getUserFriendlyErrorMessage} from '@/features/backups/utils/error-messages'
import {ChevronLeftIcon} from '@/features/files/assets/chevron-left'
import {ChevronRightIcon} from '@/features/files/assets/chevron-right'
import {RewindIcon} from '@/features/files/assets/rewind-icon'
import {CloudBreakDiagram} from '@/features/files/components/cloud-break-diagram'
import {LocationMenuItems} from '@/features/files/components/rewind/location-menu-items'
import {useRewindOverlay} from '@/features/files/components/rewind/overlay-context'
import {PreRewindDialog} from '@/features/files/components/rewind/prerewind-dialog'
import {
	getDayStarts,
	getSnapshotAgeLabel,
	getSnapshotShortTitle,
	getSnapshotTitle,
} from '@/features/files/components/rewind/snapshot-date-label'
import {RewindStage} from '@/features/files/components/rewind/stage'
import {RewindTimeline} from '@/features/files/components/rewind/timeline'
import {APPS_PATH, HOME_PATH, USE_LIST_DIRECTORY_LOAD_ITEMS} from '@/features/files/constants'
import {cloudSyncName, useCloudAccounts, useCloudActions, useCloudSyncs} from '@/features/files/hooks/use-cloud'
import {useExternalStorage} from '@/features/files/hooks/use-external-storage'
import {useFilesOperations} from '@/features/files/hooks/use-files-operations'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {useNavigate as useFilesNavigate} from '@/features/files/hooks/use-navigate'
import {useNetworkStorage} from '@/features/files/hooks/use-network-storage'
import {usePreferences} from '@/features/files/hooks/use-preferences'
import {useRewind} from '@/features/files/hooks/use-rewind'
import {useFilesStore} from '@/features/files/store/use-files-store'
import type {FileSystemItem} from '@/features/files/types'
import {cloudAccountBrand, cloudsOverlappingPath} from '@/features/files/utils/cloud'
import {getFilesErrorMessage} from '@/features/files/utils/error-messages'
import {useIsMobile} from '@/hooks/use-is-mobile'
import {useLanguage} from '@/hooks/use-language'
import {cn} from '@/lib/utils'
import {useConfirmation} from '@/providers/confirmation'
import {useGlobalFiles} from '@/providers/global-files'
import {getWallpaperAvifUrl, useWallpaper} from '@/providers/wallpaper'
import {trpcReact} from '@/trpc/trpc'
import {stripErrorCode} from '@/utils/backend-error'

import {groupRestoreByDestination} from './restore-grouping'

export function SidebarRewind() {
	const {t} = useTranslation()
	const {setRepoOpen} = useRewindOverlay()

	return (
		<div className='mt-2 mr-4 flex flex-col rounded-xl'>
			<div
				className={cn(
					'flex w-full items-center gap-1.5 rounded-lg border border-transparent from-white/[0.04] to-white/[0.08] text-12',
					'text-white/60 hover:bg-white/10 hover:bg-linear-to-b hover:text-white',
				)}
			>
				<button className='flex w-full items-center gap-[0.45rem] px-2 py-1.5' onClick={() => setRepoOpen(true)}>
					<RewindIcon className='size-5' />
					<span className='truncate'>{t('backups-rewind')}</span>
				</button>
			</div>
		</div>
	)
}

// The playhead and the windows ride one spring. It is critically damped: time
// settles where it is sent, without a bounce. It is run to rest in backups,
// not pixels: left to its defaults, a long journey is cut short a tenth of a
// backup from its end and snapped there.
const TRAVEL = {type: 'spring', stiffness: 320, damping: 36, mass: 1, restDelta: 0.001, restSpeed: 0.01} as const

type RestorePhase = 'idle' | 'running' | 'success'

// A failure is said in a notification, under the Backups icon. A cause the
// device gives in its own words can run long: it is kept to a few lines.
const notifyFailure = (title: string, description: string) =>
	toast.error(title, {
		icon: <img src={backupsIcon} alt='' draggable={false} className='size-10 shrink-0' />,
		description,
		classNames: {description: 'line-clamp-3'},
	})

export function RewindOverlay() {
	const {t} = useTranslation()
	const isMobile = useIsMobile()
	const [lang] = useLanguage()
	const {overlayOpen, setOverlayOpen, repoOpen, setRepoOpen} = useRewindOverlay()
	const [searchParams, setSearchParams] = useSearchParams()
	const {currentPath} = useFilesNavigate()
	const {preferences} = usePreferences()
	const utils = trpcReact.useUtils()

	// The folder Rewind is looking at, as Files names it. It opens on the folder
	// Files was showing, and keeps its own place from there.
	const [path, setPath] = useState<string>(HOME_PATH)
	const askedPath = useRef<string | null>(null)

	// A backup's copy of the folder on screen is listed before the backup is
	// shown, by the listing's own query, so it is already there when asked for
	const view = useRef({path, sortBy: preferences?.sortBy, sortOrder: preferences?.sortOrder})
	view.current = {path, sortBy: preferences?.sortBy, sortOrder: preferences?.sortOrder}
	const prepare = useCallback(
		(dir: string) => {
			const {path, sortBy, sortOrder} = view.current
			return utils.files.list.prefetch(
				{
					path: `/Backups/${dir}${path}`,
					limit: USE_LIST_DIRECTORY_LOAD_ITEMS.INITIAL,
					sortBy: sortBy ?? 'name',
					sortOrder: sortOrder ?? 'ascending',
				},
				// A backup does not change: a folder read once is good for the visit, so
				// coming back to a backup that is still open waits for nothing
				{staleTime: Infinity, retry: false},
			)
		},
		[utils],
	)

	const {
		repositories,
		repositoriesLoaded,
		backupsRaw,
		backupsLoading,
		backups,
		selectedRepoId,
		setSelectedRepoId,
		pendingRepoId,
		setPendingRepoId,
		selectedBackupId,
		selectedIndex,
		shownBackupId,
		isOpening,
		mountedDir,
		selectSnapshot,
		closeAll,
		canRecover,
	} = useRewind({
		overlayOpen,
		repoOpen,
		prepare,
		onOpenFailed: (error) => notifyFailure(t('rewind.open-failed'), getUserFriendlyErrorMessage(error)),
	})

	// ?rewind=open brings Rewind up from elsewhere (a file's "Restore previous
	// version", or the full-restore flow), optionally at a folder
	useEffect(() => {
		if (searchParams.get('rewind') !== 'open') return
		askedPath.current = searchParams.get('rewindPath')
		setRepoOpen(true)
		searchParams.delete('rewind')
		searchParams.delete('rewindPath')
		setSearchParams(searchParams, {replace: true})
	}, [searchParams, setSearchParams, setRepoOpen])

	// ── Where the backups are ────────────────────────────────────────────────
	const {doesHostHaveMountedShares} = useNetworkStorage()
	const {disks} = useExternalStorage()
	const describeBackupLocation = useDescribeBackupLocation()
	const connected = useMemo(
		() => repositories.filter((repo) => isRepoConnected(repo.path, doesHostHaveMountedShares, disks as any)),
		[repositories, doesHostHaveMountedShares, disks],
	)
	// With one place the backups could be, and it within reach, there is nothing to ask
	const onlyLocation = repositoriesLoaded && repositories.length === 1 && connected.length === 1 ? connected[0] : null

	const start = useCallback(
		(repoId: string) => {
			const asked = askedPath.current
			askedPath.current = null
			const from = asked ?? currentPath
			const startPath = from.startsWith(APPS_PATH) || from.startsWith(HOME_PATH) ? from : HOME_PATH
			setPath(startPath)
			void closeAll()
			setSelectedRepoId(repoId)
			setRepoOpen(false)
			setOverlayOpen(true)
		},
		[closeAll, currentPath, setOverlayOpen, setRepoOpen, setSelectedRepoId],
	)

	useEffect(() => {
		if (repoOpen && onlyLocation) start(onlyLocation.id)
	}, [repoOpen, onlyLocation, start])

	// Another location, from inside Rewind: the same folder, at now, in its history
	const switchLocation = (repoId: string) => {
		if (repoId === selectedRepoId) return
		void closeAll()
		setSelectedRepoId(repoId)
	}

	const selectedRepo = repositories.find((repo) => repo.id === selectedRepoId)
	const locationName = selectedRepo ? describeBackupLocation(selectedRepo.path).name : ''

	// ── Travelling through time ──────────────────────────────────────────────
	// position is the playhead: a backup's index, or anywhere between two while
	// it travels. spread opens the stack of cards out behind the window.
	const position = useMotionValue(0)
	const spread = useMotionValue(0)
	const scrubbing = useRef(false)
	// The same, for what is drawn: 1 while the playhead is held
	const held = useMotionValue(0)
	const reducedMotion = useReducedMotion()
	const laidOut = useRef(backups)

	useLayoutEffect(() => {
		// The list itself changed (it arrived, or was refreshed): nothing travels
		if (laidOut.current !== backups) {
			laidOut.current = backups
			position.jump(selectedIndex)
			return
		}
		if (scrubbing.current) return
		// With reduced motion, time changes without the journey
		if (reducedMotion) return position.jump(selectedIndex)
		const controls = animate(position, selectedIndex, TRAVEL)
		return () => controls.stop()
	}, [backups, position, reducedMotion, selectedIndex])

	// Rewind opens with the playhead where it belongs. Left while on its way, it
	// stopped short: a value that nothing watches any more travels no further.
	useLayoutEffect(() => {
		if (overlayOpen) position.jump(selectedIndex)
	}, [overlayOpen])

	const hasBackups = backupsRaw.length > 0
	useEffect(() => {
		if (!overlayOpen) return spread.jump(0)
		if (!hasBackups) return
		if (reducedMotion) return spread.jump(1)
		// After the window has stepped back, its history fans out behind it
		const controls = animate(spread, 1, {type: 'spring', stiffness: 150, damping: 24, delay: 0.22})
		return () => controls.stop()
	}, [hasBackups, overlayOpen, reducedMotion, spread])

	const contentRef = useRef<HTMLDivElement>(null)
	// What had focus when Rewind opened, and has it back when Rewind leaves
	const opener = useRef<HTMLElement | null>(null)
	const [restorePhase, setRestorePhase] = useState<RestorePhase>('idle')
	const isRestoring = restorePhase === 'running'

	const goTo = useCallback(
		(index: number, {hold = false}: {hold?: boolean} = {}) => {
			// Rewind takes a moment to leave, and a pointer may still be on it
			if (!overlayOpen) return
			const backup = backups[Math.min(backups.length - 1, Math.max(0, index))]
			if (backup && (backup.id !== selectedBackupId || !hold)) selectSnapshot(backup.id, {hold})
		},
		[backups, overlayOpen, selectedBackupId, selectSnapshot],
	)

	// Marks the page while Rewind is open, and once it has faded in: toasts come
	// in below its header, and the desktop behind is no longer drawn (index.css)
	useEffect(() => {
		if (!overlayOpen) return
		const root = document.documentElement
		root.dataset.rewindOpen = ''
		const settled = setTimeout(() => (root.dataset.rewindOpen = 'settled'), 400)
		return () => {
			clearTimeout(settled)
			delete root.dataset.rewindOpen
		}
	}, [overlayOpen])

	// ← and → step a backup at a time, with Shift a day at a time; Home and End
	// go to the oldest backup and to now
	const iconsView = preferences?.view === 'icons'
	useEffect(() => {
		if (!overlayOpen) return
		const onKeyDown = (event: KeyboardEvent) => {
			if (event.metaKey || event.ctrlKey || isRestoring) return
			const target = event.target as HTMLElement | null
			if (target?.closest?.('input, textarea, [contenteditable="true"], [role="menu"]')) return
			// A dialog over Rewind (a name collision, a confirmation) keeps its keys
			const dialog = target?.closest?.('[role="dialog"], [role="alertdialog"]')
			if (dialog && dialog !== contentRef.current) return
			const {viewerItem, selectedItems} = useFilesStore.getState()
			if (viewerItem) return
			const days = getDayStarts(backups)
			let next: number | null = null
			if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
				// In the icons view the arrows walk a selection, once there is one
				if (iconsView && selectedItems.length > 0 && !event.altKey && !event.shiftKey) return
				const back = event.key === 'ArrowLeft'
				if (event.shiftKey) {
					next = back
						? (days.findLast((index) => index < selectedIndex) ?? 0)
						: (days.find((index) => index > selectedIndex) ?? backups.length - 1)
				} else next = selectedIndex + (back ? -1 : 1)
			} else if (event.key === 'Home') next = 0
			else if (event.key === 'End') next = backups.length - 1
			if (next === null) return
			event.preventDefault()
			event.stopImmediatePropagation()
			goTo(next)
		}
		window.addEventListener('keydown', onKeyDown, true)
		return () => window.removeEventListener('keydown', onKeyDown, true)
	}, [backups, goTo, iconsView, isRestoring, overlayOpen, selectedIndex])

	// ── Bringing files back ──────────────────────────────────────────────────
	const {resolveCopyCollisionsOrAbort} = useFilesOperations()
	const {data: clouds} = useCloudSyncs()
	const {data: accounts} = useCloudAccounts()
	const {restoreFiles} = useCloudActions()
	const confirm = useConfirmation()
	const {operations} = useGlobalFiles()
	const selectedCount = useFilesStore((s) => s.selectedItems.length)
	// A touch screen opens what is tapped, so it selects in a mode of its own,
	// which the pill offers
	const isTouchDevice = useIsTouchDevice()
	const isSelecting = useFilesStore((s) => s.isSelectingOnMobile)
	// What was just brought back, to point it out once Rewind is back at now
	const [restored, setRestored] = useState<{names: string[]; directory: string} | null>(null)
	const restoredCount = useRef(0)
	const backToNow = useRef<ReturnType<typeof setTimeout>>(undefined)

	const restoreSelected = async () => {
		if (!canRecover || !mountedDir || isRestoring) return
		try {
			const groups = groupRestoreByDestination(useFilesStore.getState().selectedItems, mountedDir)

			// Complete every collision choice before changing Cloud state.
			const workItems: {path: string; toDirectory: string; collision: 'error' | 'replace' | 'keep-both'}[] = []
			for (const [destDir, paths] of groups) {
				const items = await resolveCopyCollisionsOrAbort({fromPaths: paths, toDirectory: destDir})
				workItems.push(...items)
			}
			if (workItems.length === 0) return

			// Restoring into an active cloud destination is rejected by the
			// backend (the mirror is read-only, and the next sync would revert the
			// restored files anyway). Offer to stop the affected clouds instead:
			// their local files are kept and the folders become ordinary folders.
			// Overlap is checked per restored item's target path, not the shared
			// destination directory: restoring one folder into /Home must not
			// implicate sibling mirrors that also live under /Home.
			const targetPaths = workItems.map(
				({path, toDirectory}) => `${toDirectory}/${path.split('/').filter(Boolean).at(-1)}`,
			)
			const affectedClouds = [
				...new Map(
					targetPaths
						.flatMap((targetPath) => cloudsOverlappingPath(clouds, targetPath))
						.map((cloud) => [cloud.id, cloud] as const),
				).values(),
			]
			if (affectedClouds.length > 0) {
				// One brand logo when the affected clouds agree, generic cloud otherwise
				const brands = new Set(
					affectedClouds.map((cloud) => {
						const account = accounts?.find(({id}) => id === cloud.accountId)
						return account ? cloudAccountBrand(account) : 'cloud'
					}),
				)
				const diagramProvider = brands.size === 1 ? [...brands][0] : undefined
				try {
					await confirm({
						title: t('files-cloud.rewind-confirm-title'),
						message: (
							<>
								<CloudBreakDiagram provider={diagramProvider} />
								{t('files-cloud.rewind-confirm-message', {
									folders: affectedClouds.map(cloudSyncName).join(', '),
								})}
							</>
						),
						actions: [
							{label: t('files-cloud.rewind-confirm-action'), value: 'remove', variant: 'destructive'},
							{label: t('cancel'), value: 'cancel', variant: 'default'},
						],
					})
				} catch {
					// User cancelled the restore
					return
				}
			}

			setRestorePhase('running')
			restoredCount.current = workItems.length

			// The backend pauses affected mirrors, restores every item, and
			// removes their definitions only after all copies succeed.
			await restoreFiles(
				affectedClouds.map(({id}) => id),
				workItems,
			)

			// The pill says so for a moment, then Rewind travels back to now,
			// where what was restored is waiting, selected
			setRestorePhase('success')
			const names = workItems.map(({path}) => path.split('/').filter(Boolean).at(-1)!)
			void utils.files.list.invalidate()
			backToNow.current = setTimeout(() => {
				setRestored({names, directory: workItems[0].toDirectory})
				selectSnapshot('current')
				backToNow.current = setTimeout(() => {
					setRestored(null)
					setRestorePhase('idle')
				}, 2600)
			}, 850)
		} catch (error) {
			// What was selected stays selected, so the pill goes back to offering the same
			setRestorePhase('idle')
			// A cause Files knows is said in its words; any other, as the device put it
			const cause = error instanceof Error ? stripErrorCode(getFilesErrorMessage(error.message)) : ''
			notifyFailure(t('rewind.restore-failed'), cause || t('rewind.restore-error-description'))
		}
	}

	// Back at now after a restore: what came back is selected in its folder
	useEffect(() => {
		if (!restored || shownBackupId !== 'current') return
		let stale = false
		setPath(restored.directory)
		utils.files.list
			.fetch({path: restored.directory, limit: 5000})
			.then((listing) => {
				if (stale) return
				const names = new Set(restored.names)
				const items = (listing.files as FileSystemItem[]).filter((file) => names.has(file.name))
				if (items.length) useFilesStore.getState().setSelectedItems(items)
			})
			.catch(() => {})
		return () => {
			stale = true
		}
	}, [restored, shownBackupId, utils])

	// Copies out of a backup report their progress as they go
	const restorePercent = useMemo(() => {
		const copies = operations.filter((op) => op.type === 'copy' && op.file.path.startsWith('/Backups/'))
		if (!copies.length) return null
		return Math.round(copies.reduce((sum, op) => sum + (op.percent ?? 0), 0) / copies.length)
	}, [operations])

	const pill: PillState =
		restorePhase === 'running'
			? 'running'
			: restorePhase === 'success'
				? 'done'
				: selectedBackupId === 'current' || isOpening
					? null
					: canRecover
						? 'ready'
						: // A touch screen opens what is tapped: selecting is a mode, and this is the way in
							isTouchDevice && !isSelecting
							? 'pick'
							: null

	const handleOpenChange = (isOpen: boolean) => {
		if (isOpen) return setOverlayOpen(true)
		// A restore is seen through to its end
		if (isRestoring) return
		clearTimeout(backToNow.current)
		setRestorePhase('idle')
		setRestored(null)
		// Left with the playhead in hand (Escape, mid-drag): it is let go
		scrubbing.current = false
		held.set(0)
		// Rewind leaves at once; the backups it opened are closed behind it
		void closeAll()
		setOverlayOpen(false)
	}

	const {wallpaper} = useWallpaper()
	const cardWallpaper = wallpaper?.id ? getWallpaperAvifUrl(wallpaper, 'medium') : wallpaper?.url
	const backdropWallpaper = wallpaper?.id ? getWallpaperAvifUrl(wallpaper, 'small') : wallpaper?.url
	const glassWallpaper = wallpaper?.id ? getWallpaperAvifUrl(wallpaper, 'thumbnails') : wallpaper?.url

	const selected = backups[selectedIndex]
	const caption = backupsLoading
		? t('rewind.loading-backups')
		: !hasBackups
			? t('rewind.no-backups')
			: selectedBackupId === 'current'
				? t('rewind.now-caption')
				: getSnapshotAgeLabel(selected, lang)

	const stepButton =
		'inline-flex size-9 shrink-0 items-center justify-center rounded-full bg-white/8 text-white/80 transition-[background-color,transform,opacity] duration-150 hover:bg-white/14 active:scale-[0.94] disabled:pointer-events-none disabled:opacity-30'

	return (
		<TooltipProvider>
			<PreRewindDialog
				open={repoOpen && !onlyLocation}
				onOpenChange={(open) => {
					if (!open) askedPath.current = null
					setRepoOpen(open)
				}}
				repos={repositoriesLoaded ? repositories : undefined}
				pendingRepoId={pendingRepoId}
				setPendingRepoId={(id) => setPendingRepoId(id)}
				onStart={start}
			/>

			<Dialog open={overlayOpen} onOpenChange={handleOpenChange}>
				<DialogPrimitive.Portal>
					<DialogPrimitive.Overlay className='umbrel-rewind-fade fixed inset-0 z-50 bg-black' />
					<DialogPrimitive.Content
						ref={contentRef}
						aria-describedby={undefined}
						// Rewind itself takes focus, not the first control inside: the
						// arrow keys are time's, and Tab starts from the top
						onOpenAutoFocus={(event) => {
							event.preventDefault()
							opener.current = document.activeElement as HTMLElement | null
							contentRef.current?.focus({preventScroll: true})
						}}
						onCloseAutoFocus={(event) => {
							event.preventDefault()
							opener.current?.focus({preventScroll: true})
						}}
						className='umbrel-rewind-fade fixed inset-0 z-50 flex h-svh w-screen flex-col overflow-hidden pt-(--safe-top) outline-hidden'
					>
						<DialogPrimitive.Title className='sr-only'>{t('rewind')}</DialogPrimitive.Title>

						{/* The room Rewind happens in: the wallpaper, far away and out of focus.
						    It is blurred once and never moves, so it costs nothing to keep. */}
						<div aria-hidden className='absolute inset-0 -z-10 overflow-hidden bg-black contrast-more:hidden'>
							<div
								className='absolute -inset-24 bg-cover bg-center [filter:blur(64px)_brightness(0.3)_saturate(1.3)]'
								style={backdropWallpaper ? {backgroundImage: `url(${backdropWallpaper})`} : undefined}
							/>
						</div>

						{/* Where in time this is. The mark, the date and the close button stand on one line. */}
						<header className='relative flex h-[60px] shrink-0 items-start justify-center px-14 pt-[11px] md:h-16 md:pt-[9px] lg:h-[76px] lg:pt-[19px]'>
							<div className='absolute top-[22px] left-4 flex -translate-y-1/2 items-center gap-2 md:left-6 lg:top-8'>
								<RewindIcon className='h-[22px] w-auto' />
								{/* On a tablet the date needs the room: the mark alone says Rewind */}
								<span className='hidden text-15 font-semibold -tracking-2 text-white lg:inline'>
									{t('backups-rewind')}
								</span>
								{/* With one place the backups could be, there is nothing to say or choose */}
								{locationName && repositories.length > 1 ? (
									<DropdownMenu>
										<DropdownMenuTrigger asChild>
											<button
												type='button'
												disabled={isRestoring}
												className='ml-1 hidden h-6 items-center gap-1 rounded-full bg-white/8 pr-1.5 pl-2.5 text-11 text-white/60 outline-hidden transition-colors hover:bg-white/14 hover:text-white/90 focus-visible:ring-2 focus-visible:ring-white/25 disabled:pointer-events-none disabled:opacity-50 data-[state=open]:bg-white/14 data-[state=open]:text-white/90 md:inline-flex'
											>
												<span className='max-w-[160px] truncate'>{locationName}</span>
												<ChevronDown />
											</button>
										</DropdownMenuTrigger>
										<DropdownMenuContent align='start' sideOffset={8} className='z-[60] w-[280px]'>
											<LocationMenuItems
												repositories={repositories}
												isConnected={(id) => connected.some((repo) => repo.id === id)}
												selectedId={selectedRepoId}
												onSelect={switchLocation}
											/>
										</DropdownMenuContent>
									</DropdownMenu>
								) : null}
							</div>
							<div className='flex min-w-0 flex-col items-center gap-1 text-center'>
								<h2 className='max-w-full truncate text-[17px] leading-tight font-semibold -tracking-2 text-white md:text-[21px]'>
									{/* A phone has no room for "Wednesday, December 2 at 2:13 AM" */}
									<span className='md:hidden'>{getSnapshotShortTitle(selected, lang)}</span>
									<span className='hidden md:inline'>{getSnapshotTitle(selected, lang)}</span>
								</h2>
								<p className='text-12 leading-none text-white/50 tabular-nums'>{caption}</p>
							</div>
							{/* A restore is seen through to its end, so there is no leaving while one runs */}
							{isRestoring ? null : <DialogCloseButton surface='immersive' />}
						</header>

						{/* The window, and its history behind it */}
						<div className='relative min-h-0 flex-1 px-2 md:px-6'>
							<motion.div
								className={cn(
									'relative mx-auto size-full',
									// Room on each side for the cards behind: an eighth of the screen, within reason
									!isMobile && 'max-w-[min(1480px,calc(100vw-2*clamp(100px,12.5vw,180px)))]',
								)}
								initial={reducedMotion ? false : {opacity: 0, scale: 1.045}}
								animate={{opacity: 1, scale: 1}}
								transition={{duration: 0.45, ease: [0.22, 1, 0.36, 1]}}
							>
								<RewindStage
									backups={backups}
									position={position}
									selectedIndex={selectedIndex}
									held={held}
									spread={spread}
									lang={lang}
									wallpaperUrl={cardWallpaper}
									glassUrl={glassWallpaper}
									mountedDir={mountedDir}
									busy={isOpening}
									stacked={!isMobile}
									path={path}
									onPath={setPath}
								>
									<RestorePill
										state={pill}
										count={restorePhase === 'idle' ? selectedCount : restoredCount.current}
										percent={restorePercent}
										onRestore={restoreSelected}
										onPick={() => useFilesStore.getState().setIsSelectingOnMobile(true)}
									/>
								</RewindStage>
							</motion.div>
						</div>

						{/* Time itself: a mark for every backup, and the playhead */}
						<footer
							className={cn(
								'mx-auto flex w-full max-w-[1180px] shrink-0 items-start gap-2 px-3 pt-9 pb-[calc(env(safe-area-inset-bottom,0px)+10px)] transition-opacity duration-300 md:gap-4 md:px-6 md:pb-4',
								hasBackups ? 'opacity-100' : 'opacity-0',
							)}
						>
							<button
								type='button'
								aria-label={t('rewind.previous-backup')}
								className={cn(stepButton, 'mt-1 hidden md:inline-flex')}
								disabled={isRestoring || selectedIndex <= 0}
								onClick={() => goTo(selectedIndex - 1)}
							>
								<ChevronLeftIcon className='size-4' />
							</button>
							<div className='min-w-0 flex-1'>
								<RewindTimeline
									backups={backups}
									position={position}
									selectedIndex={selectedIndex}
									lang={lang}
									disabled={isRestoring || !hasBackups}
									onSelect={goTo}
									onScrub={(at) => {
										if (!overlayOpen) return
										scrubbing.current = true
										held.set(1)
										position.set(at)
										// The playhead and the date follow the pointer; the backup
										// under it is opened once it is let go
										goTo(Math.round(at), {hold: true})
									}}
									onScrubEnd={() => {
										scrubbing.current = false
										held.set(0)
										if (!overlayOpen) return
										animate(position, selectedIndex, TRAVEL)
										goTo(selectedIndex)
									}}
								/>
							</div>
							<button
								type='button'
								aria-label={t('rewind.next-backup')}
								className={cn(stepButton, 'mt-1 hidden md:inline-flex')}
								disabled={isRestoring || selectedIndex >= backups.length - 1}
								onClick={() => goTo(selectedIndex + 1)}
							>
								<ChevronRightIcon className='size-4' />
							</button>
						</footer>
					</DialogPrimitive.Content>
				</DialogPrimitive.Portal>
			</Dialog>
		</TooltipProvider>
	)
}

type PillState = null | 'pick' | 'ready' | 'running' | 'done'

// The one place restoring happens: it asks for a selection, offers to bring
// it back, shows the work, and says when it is done
function RestorePill({
	state,
	count,
	percent,
	onRestore,
	onPick,
}: {
	state: PillState
	count: number
	percent: number | null
	onRestore: () => void
	onPick: () => void
}) {
	const {t} = useTranslation()
	const actionable = state === 'pick' || state === 'ready'
	return (
		// Centred on the window, whatever it holds. Always there, so what it comes
		// to say (restoring, restored) is read out as it changes.
		<div
			role='status'
			className='pointer-events-none absolute right-[calc(var(--rewind-scale)*12px)] bottom-[calc(var(--rewind-scale)*12px+12px)] left-[calc(var(--rewind-scale)*12px)] z-20 flex justify-center px-3 md:right-[calc(var(--rewind-scale)*24px)] md:bottom-[calc(var(--rewind-scale)*24px+12px)] md:left-[calc(var(--rewind-scale)*24px)]'
		>
			<AnimatePresence>
				{state ? (
					<motion.div
						className='flex max-w-full min-w-0 justify-center'
						initial={{opacity: 0, y: 12, scale: 0.96}}
						animate={{opacity: 1, y: 0, scale: 1}}
						exit={{opacity: 0, y: 8, scale: 0.98, transition: {duration: 0.16, ease: 'easeIn'}}}
						transition={{type: 'spring', stiffness: 420, damping: 34}}
					>
						<motion.button
							layout
							type='button'
							disabled={!actionable}
							onClick={state === 'pick' ? onPick : onRestore}
							style={{borderRadius: 999}}
							transition={{type: 'spring', stiffness: 420, damping: 36}}
							className={cn(
								'pointer-events-auto inline-flex h-10 max-w-full items-center overflow-hidden px-5 text-13 font-medium whitespace-nowrap shadow-[0_10px_30px_-6px_rgba(0,0,0,0.6)] transition-[background-color,color] duration-200',
								state === 'pick' && 'bg-[#1b1b1e]/95 text-white ring-1 ring-white/12 ring-inset active:scale-[0.97]',
								(state === 'ready' || state === 'done') && 'bg-white text-black',
								state === 'ready' && 'hover:bg-white/90 active:scale-[0.97]',
								state === 'running' && 'bg-[#1b1b1e]/95 text-white ring-1 ring-white/12 ring-inset',
							)}
						>
							<AnimatePresence mode='popLayout' initial={false}>
								<motion.span
									key={state}
									layout='position'
									className='inline-flex items-center gap-2'
									initial={{opacity: 0}}
									animate={{opacity: 1}}
									exit={{opacity: 0}}
									transition={{duration: 0.14}}
								>
									{state === 'pick' ? t('rewind.select-touch') : null}
									{state === 'ready' ? t('rewind.restore-count', {count}) : null}
									{state === 'running' ? (
										<>
											<span className='size-3.5 animate-spin rounded-full border-[1.5px] border-white/25 border-t-white' />
											{t('rewind.restoring')}
											{percent !== null ? <span className='text-white/50 tabular-nums'>{percent}%</span> : null}
										</>
									) : null}
									{state === 'done' ? (
										<>
											<TbCheck className='size-4' strokeWidth={2.5} />
											{t('rewind.restored-count', {count})}
										</>
									) : null}
								</motion.span>
							</AnimatePresence>
						</motion.button>
					</motion.div>
				) : null}
			</AnimatePresence>
		</div>
	)
}
