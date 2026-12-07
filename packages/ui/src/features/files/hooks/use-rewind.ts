import {startTransition, useCallback, useEffect, useMemo, useRef, useState} from 'react'

import {useBackups, useMountBackup, useRepositoryBackups, useUnmountBackup} from '@/features/backups/hooks/use-backups'
import type {Backup, BackupRepository} from '@/features/backups/hooks/use-backups'
import {useIsMember} from '@/features/files/hooks/use-home-path'
import {useFilesStore} from '@/features/files/store/use-files-store'
import {trpcReact} from '@/trpc/trpc'

export type RewindBackup = {id: string; time: number}

// How long the playhead rests on a backup before it is opened. Stepping or
// dragging past a dozen backups then opens only the one that is stopped on.
const SETTLE_MS = 260

// Backups opened in this visit stay open, so going back to one is instant.
// Each is a mounted filesystem on the device, so only a few are kept.
const MAX_OPEN_BACKUPS = 3

// Once a backup has been on screen this long, the one before it is opened
// too, unseen: the next step back in time is then there the moment it is taken
const PREWARM_MS = 900

// How long a backup's folder may take to list before the backup is shown anyway
const PREPARE_MS = 1500

// Resolves when the work does, or after a moment, whichever is first; never rejects
const ready = (work: Promise<unknown> | undefined) =>
	work
		? Promise.race([work.catch(() => {}), new Promise((resolve) => setTimeout(resolve, PREPARE_MS))])
		: Promise.resolve()

export function useRewind({
	overlayOpen,
	repoOpen,
	prepare,
	onOpenFailed,
}: {
	overlayOpen: boolean
	repoOpen: boolean
	// Gets a just-opened backup ready to be looked at (its folder's listing
	// fetched), so the files on screen change in one step, never through a blank
	prepare?: (dir: string) => Promise<unknown>
	// The backup the playhead rests on could not be opened
	onOpenFailed?: (error: unknown) => void
}) {
	const [selectedRepoId, setSelectedRepoId] = useState<string | null>(null)
	const [pendingRepoId, setPendingRepoId] = useState<string | null>(null)

	// Where the playhead is. It moves the moment it is asked to.
	const [selectedBackupId, setSelectedBackupId] = useState<string>('current')
	// The backup whose files are on screen. It follows the playhead once that
	// backup has been opened.
	const [shown, setShown] = useState<{id: string; dir: string | null}>({id: 'current', dir: null})
	const shownRef = useRef(shown)
	shownRef.current = shown
	const selectedRef = useRef(selectedBackupId)
	selectedRef.current = selectedBackupId

	// Backup id → the directory it is mounted in, least recently used first
	const openBackups = useRef(new Map<string, string>())
	// Backups on their way to being opened, so no backup is opened twice at once
	const opening = useRef(new Map<string, Promise<string>>())
	const request = useRef(0)
	// Rewind has been left: a backup that finishes opening after that is closed again
	const closed = useRef(false)
	const settleTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	const prewarmTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
	const prepareRef = useRef(prepare)
	prepareRef.current = prepare
	const onOpenFailedRef = useRef(onOpenFailed)
	onOpenFailedRef.current = onOpenFailed

	// Known before Rewind is asked for, so it can open without a question when
	// there is only one place the backups could be. Members have no Rewind.
	const isMember = useIsMember()
	const {repositories: repositoriesRaw} = useBackups({repositoriesEnabled: !isMember})
	const listBackupsQ = useRepositoryBackups(selectedRepoId || undefined, {
		enabled: overlayOpen && !!selectedRepoId,
		staleTime: 10_000,
	})
	const {mutateAsync: mountNow} = useMountBackup()
	const {unmountBackup: unmountNow} = useUnmountBackup()
	// The hooks hand back new functions on every render. Everything below goes
	// through this, so a render never restarts a timer that is counting down.
	const device = useRef({mountNow, unmountNow})
	device.current = {mountNow, unmountNow}
	// Unmounts on their way. No backup is opened until they are through: it could
	// be found still mounted, and be gone a moment later.
	const unmounting = useRef(new Set<Promise<void>>())
	const unmountBackup = useCallback((dir: string) => {
		const done = device.current.unmountNow(dir).finally(() => unmounting.current.delete(done))
		unmounting.current.add(done)
		return done
	}, [])
	const utils = trpcReact.useUtils()
	const selectedItems = useFilesStore((s) => s.selectedItems)
	const resetInteractionState = useFilesStore((s) => s.resetInteractionState)

	const repositories = useMemo(() => (repositoriesRaw as BackupRepository[]) || [], [repositoriesRaw])
	// While another location's list is fetched the query stands in the last
	// one's. That is not this location's history, so it counts as still loading.
	const listed = listBackupsQ.isPlaceholderData ? undefined : (listBackupsQ.data as Backup[] | undefined)
	const backupsRaw = useMemo(() => listed || [], [listed])
	const backupsLoading = listBackupsQ.isLoading || listBackupsQ.isPlaceholderData
	const backups = useMemo<RewindBackup[]>(() => {
		const items = backupsRaw.map((b) => ({id: b.id as string, time: b.time as number})).sort((a, b) => a.time - b.time)
		return [...items, {id: 'current', time: Date.now()}]
	}, [backupsRaw])
	const selectedIndex = useMemo(() => {
		const index = backups.findIndex((b) => b.id === selectedBackupId)
		return index === -1 ? backups.length - 1 : index
	}, [backups, selectedBackupId])

	useEffect(() => {
		if ((overlayOpen || repoOpen) && !selectedRepoId) {
			const first = repositories[0]
			if (first) setSelectedRepoId(first.id)
		}
	}, [overlayOpen, repoOpen, selectedRepoId, repositories])

	useEffect(() => {
		if (repoOpen && !pendingRepoId) {
			const first = repositories[0]
			if (first) setPendingRepoId(first.id)
		}
	}, [repoOpen, pendingRepoId, repositories])

	// A backup left mounted by an earlier visit (a closed tab, a reload) is
	// reused: its directory is named after the backup's time.
	const findLeftoverMount = useCallback(
		async (targetId: string): Promise<string | null> => {
			const match = backupsRaw.find((b) => b.id === targetId)
			if (!match) return null
			const directoryName = new Date(match.time).toISOString()
			try {
				// Asked of the device each time: a mount seen a moment ago may be gone
				await utils.files.list.fetch({path: `/Backups/${directoryName}/Home`, limit: 1}, {staleTime: 0})
				return directoryName
			} catch {
				return null
			}
		},
		[backupsRaw, utils],
	)

	const closeLeastRecent = useCallback(() => {
		const open = openBackups.current
		for (const [id, dir] of open) {
			if (open.size <= MAX_OPEN_BACKUPS) break
			if (id === shownRef.current.id || id === selectedRef.current) continue
			open.delete(id)
			// Two ids never share a mount on a real device, but nothing here relies on that
			if (![...open.values()].includes(dir)) void unmountBackup(dir)
		}
	}, [unmountBackup])

	// Opens a backup once, however many ask for it while it is on its way
	const mount = useCallback(
		(targetId: string) => {
			const pending = opening.current.get(targetId)
			if (pending) return pending
			const promise = (async () => {
				await Promise.all(unmounting.current)
				const leftover = await findLeftoverMount(targetId)
				if (leftover) return leftover
				return (await device.current.mountNow({backupId: targetId})) as string
			})().finally(() => opening.current.delete(targetId))
			opening.current.set(targetId, promise)
			return promise
		},
		[findLeftoverMount],
	)

	const open = useCallback(
		async (targetId: string, token: number) => {
			if (targetId === 'current') {
				startTransition(() => setShown({id: 'current', dir: null}))
				return
			}
			let dir = openBackups.current.get(targetId)
			if (dir) openBackups.current.delete(targetId)
			else dir = await mount(targetId)
			// Rewind was closed while this backup was being opened
			if (closed.current) return void unmountBackup(dir)
			openBackups.current.set(targetId, dir)
			// Its folder is read before it is shown. The wait is bounded: a folder
			// that is slow to list shows its own loading instead.
			if (token === request.current) await ready(prepareRef.current?.(dir))
			// The playhead has moved on: the backup stays open for a way back, unseen.
			// The files are drawn as a transition, in slices between frames: the
			// cards behind them are mid-turn, and must not be held up.
			if (token === request.current) startTransition(() => setShown({id: targetId, dir}))
			closeLeastRecent()
		},
		[closeLeastRecent, mount, unmountBackup],
	)

	// With a backup on screen, the one before it is made ready
	useEffect(() => {
		clearTimeout(prewarmTimer.current)
		// Only while the playhead rests on what is on screen: on its way elsewhere, that comes first
		if (!overlayOpen || shown.id === 'current' || selectedBackupId !== shown.id) return
		const index = backups.findIndex((b) => b.id === shown.id)
		const before = index > 0 ? backups[index - 1] : undefined
		if (!before || openBackups.current.has(before.id)) return
		prewarmTimer.current = setTimeout(() => {
			mount(before.id)
				.then((dir) => {
					if (closed.current) return void unmountBackup(dir)
					if (openBackups.current.has(before.id)) return
					openBackups.current.set(before.id, dir)
					closeLeastRecent()
					void prepareRef.current?.(dir)
				})
				// A backup opened ahead of time fails without a word: nobody asked for it
				.catch(() => {})
		}, PREWARM_MS)
		return () => clearTimeout(prewarmTimer.current)
	}, [backups, closeLeastRecent, mount, overlayOpen, selectedBackupId, shown.id, unmountBackup])

	// Moves the playhead now, and opens the backup once the playhead rests
	const selectSnapshot = useCallback(
		(targetId: string, {now = false, hold = false}: {now?: boolean; hold?: boolean} = {}) => {
			closed.current = false
			// What was selected is let go as the playhead leaves the backup it was
			// selected in, once: not again for every backup passed on the way
			const leaving = selectedRef.current === shownRef.current.id && targetId !== shownRef.current.id
			if (leaving) resetInteractionState()
			selectedRef.current = targetId
			setSelectedBackupId(targetId)
			const token = ++request.current
			clearTimeout(settleTimer.current)
			// While the playhead is held (dragged), nothing is opened: only where it is let go
			if (targetId === shownRef.current.id || hold) return
			const instant = now || targetId === 'current' || openBackups.current.has(targetId)
			settleTimer.current = setTimeout(
				() => {
					open(targetId, token).catch((error) => {
						// The playhead has moved on: nobody is waiting for this backup any more
						if (token !== request.current) return
						// It goes back to what is on screen, and the failure is said
						setSelectedBackupId(shownRef.current.id)
						onOpenFailedRef.current?.(error)
					})
				},
				instant ? 0 : SETTLE_MS,
			)
		},
		[open, resetInteractionState],
	)

	const closeAll = useCallback(async () => {
		closed.current = true
		clearTimeout(settleTimer.current)
		clearTimeout(prewarmTimer.current)
		request.current++
		const dirs = new Set(openBackups.current.values())
		openBackups.current.clear()
		setShown({id: 'current', dir: null})
		setSelectedBackupId('current')
		// What was selected or open in a backup goes with it
		resetInteractionState()
		await Promise.all([...dirs].map((dir) => unmountBackup(dir)))
	}, [resetInteractionState, unmountBackup])

	// Leaving Files with Rewind open leaves no backup mounted behind
	useEffect(() => () => void closeAll(), [closeAll])

	// A backup that is no longer in the list (pruned while Rewind was open) cannot be looked at
	useEffect(() => {
		if (selectedBackupId !== 'current' && !backups.some((b) => b.id === selectedBackupId)) selectSnapshot('current')
	}, [backups, selectedBackupId, selectSnapshot])

	const mountedDir = shown.dir
	const isOpening = selectedBackupId !== shown.id

	const canRecover = useMemo(() => {
		if (!mountedDir || isOpening) return false
		if (!selectedItems.length) return false
		const baseHome = `/Backups/${mountedDir}/Home`
		const baseApps = `/Backups/${mountedDir}/Apps`
		return selectedItems.every((i) => i.path.startsWith(baseHome) || i.path.startsWith(baseApps))
	}, [mountedDir, isOpening, selectedItems])

	return {
		repositories,
		// Until the list arrives, repositories is empty without meaning there are none
		repositoriesLoaded: repositoriesRaw !== undefined,
		backupsRaw,
		backupsLoading,
		backups,

		selectedRepoId,
		setSelectedRepoId,
		pendingRepoId,
		setPendingRepoId,

		selectedBackupId,
		selectedIndex,
		shownBackupId: shown.id,
		isOpening,

		mountedDir,
		selectSnapshot,
		closeAll,

		canRecover,
	}
}
