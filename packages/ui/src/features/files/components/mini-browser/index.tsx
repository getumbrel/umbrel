import {useQuery} from '@tanstack/react-query'
import {ChevronRight, FolderPlus, Loader2} from 'lucide-react'
import {createContext, useContext, useEffect, useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {Button} from '@/components/ui/button'
import {Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle} from '@/components/ui/dialog'
import {toast} from '@/components/ui/toast'
import {BACKUP_FILE_NAME} from '@/features/backups/utils/filepath-helpers'
import {EmptyFolderIcon} from '@/features/files/assets/empty-folder-icon'
import externalStorageIcon from '@/features/files/assets/external-storage-icon.png'
import activeNasIcon from '@/features/files/assets/nas-icon-active.png'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {EXTERNAL_STORAGE_PATH, NETWORK_STORAGE_PATH} from '@/features/files/constants'
import {useListDirectory} from '@/features/files/hooks/use-list-directory'
import type {FileSystemItem} from '@/features/files/types'
import {getFilesErrorMessage} from '@/features/files/utils/error-messages'
import {formatFilesystemSize} from '@/features/files/utils/format-filesystem-size'
import {isDirectoryANetworkDevice} from '@/features/files/utils/is-directory-a-network-device-or-share'
import {useIsMobile, useIsSmallMobile} from '@/hooks/use-is-mobile'
import {cn} from '@/lib/utils'
import {trpcReact} from '@/trpc/trpc'
import {t} from '@/utils/i18n'

type MiniBrowserProps = {
	open: boolean
	onOpenChange: (open: boolean) => void
	// The root path to start the tree from (shows contents directly)
	rootPath: string
	// Optional custom directory source. When provided, the tree lists entries via this
	// function instead of the local filesystem, e.g. to browse a cloud remote.
	listDirectory?: (path: string) => Promise<FileSystemItem[]>
	// Optional multiple root paths — when provided, each root is rendered as a
	// top-level expandable node instead of listing a single root's contents.
	rootPaths?: string[]
	// The path to expand to when the browser is opened
	onOpenPath?: string
	// If true (default), preselects onOpenPath when opened. Set false to require explicit selection.
	preselectOnOpen?: boolean
	onSelect?: (path: string) => void
	// Allow selecting files and folders, or only folders (defaults to files-and-folders)
	selectionMode?: 'files-and-folders' | 'folders'
	// Entries that can't be picked, such as the folders already in the list this
	// picker adds to. They are dimmed and can't be highlighted, but still open, as
	// what is inside one may be free to pick.
	disabledPaths?: string[]
	title?: string
	// Optional faded description below the title
	subtitle?: React.ReactNode
	// optional actions to render in the browser. e.g., "add NAS" button to open the add NAS dialog
	actions?: React.ReactNode
	// Optional function gating only the confirm button: every entry allowed by
	// selectionMode stays highlightable for navigation (and as a New Folder
	// target), but the selection can only be confirmed when it passes
	selectableFilter?: (entry: FileSystemItem) => boolean
	// Allow creating new folders
	allowNewFolderCreation?: boolean
	// Custom button label (overrides default based on selectionMode)
	selectButtonLabel?: string
	// Show each entry's size at the end of its row
	showSizes?: boolean
}

// Visual indentation cap the Tree so it doesn't get too wide and overflow
const INDENT_PER_LEVEL = 16
const MAX_INDENT_LEVELS = 9
const MOBILE_MAX_INDENT_LEVELS = 6
// A size at the end of a row takes about three levels of indentation's room.
// A phone's rows have none to spare, so there it comes out of the indentation, not the name
const SIZE_INDENT_LEVELS = 3
// Number of ancestor segments (in addition to the final name) to include in the compact path label
const PATH_ANCESTORS_TO_SHOW = 1

// Truncates a path to a compact string with the given number of ancestors to show
// e.g., /a/b/c/d.txt -> a/b/c/d.txt -> …/d.txt
function formatCompactPath(path: string, ancestorsToShow: number) {
	const parts = path.replace(/\/+$/, '').split('/').filter(Boolean)
	const take = Math.max(1, Math.min(parts.length, ancestorsToShow + 1))
	const last = parts.slice(-take)
	const prefix = parts.length > last.length ? '…/' : ''
	return prefix + last.join('/')
}

// How many levels the tree indents before deeper entries show a compact path instead
function useMaxIndentLevels(showSizes: boolean) {
	if (!useIsSmallMobile()) return MAX_INDENT_LEVELS
	return showSizes ? MOBILE_MAX_INDENT_LEVELS - SIZE_INDENT_LEVELS : MOBILE_MAX_INDENT_LEVELS
}

// The entries that can't be picked, for every row to know whether it is one
const DisabledPaths = createContext<ReadonlySet<string>>(new Set())

// MAIN COMPONENT
export function MiniBrowser({
	open,
	onOpenChange,
	rootPath,
	listDirectory,
	rootPaths,
	disabledPaths = [],
	onOpenPath = rootPath,
	preselectOnOpen = true,
	onSelect,
	selectionMode = 'files-and-folders',
	title = t('mini-browser.default-title'),
	subtitle,
	actions,
	selectableFilter,
	allowNewFolderCreation = false,
	selectButtonLabel,
	showSizes = false,
}: MiniBrowserProps) {
	const {t} = useTranslation()
	const [selected, setSelected] = useState<{path: string; isDirectory: boolean} | null>(null)
	const [newFolder, setNewFolder] = useState<(FileSystemItem & {isNew: boolean}) | null>(null)
	const utils = trpcReact.useUtils()
	const isMobile = useIsMobile()
	// Callers pass a new array on every render, so the set is made from what is in it
	const disabledKey = disabledPaths.join('\0')
	const disabledSet = useMemo(() => new Set(disabledKey ? disabledKey.split('\0') : []), [disabledKey])

	// Set selection on open if preselectOnOpen is true
	// e.g., if we want to show a previously selected path when the mini browser is opened
	useEffect(() => {
		if (!open) return
		if (preselectOnOpen) setSelected({path: onOpenPath, isDirectory: true})
		else setSelected(null)
		setNewFolder(null) // Clear any pending new folder when dialog opens
	}, [open, onOpenPath, preselectOnOpen])

	const finalSelectButtonLabel = selectButtonLabel ?? t('mini-browser.select')

	const isSelectionValid = (() => {
		// Must have a selection
		if (!selected) return false

		// Must not be in disabled paths
		if (disabledSet.has(selected.path)) return false

		// Use custom filter if provided
		if (selectableFilter) {
			return selectableFilter({
				path: selected.path,
				type: selected.isDirectory ? 'directory' : 'file',
				name: selected.path.split('/').pop() || '',
			} as FileSystemItem)
		}

		// Default validation based on selection mode
		// Allow both files and folders
		if (selectionMode === 'files-and-folders') return true

		// Only allow folders
		if (selectionMode === 'folders') return selected.isDirectory

		// Fallback: no valid selection
		return false
	})()

	const createFolder = trpcReact.files.createDirectory.useMutation({
		onSuccess: (_, {path}: {path: string}) => {
			setNewFolder(null)
			utils.files.list.invalidate()
			// Select the newly created folder
			setSelected({path, isDirectory: true})
		},
		onError: (error) => {
			toast.error(t('files-error.create-folder', {message: getFilesErrorMessage(error.message)}), {area: 'files'})
			setNewFolder(null)
		},
	})

	const effectiveRootPath = rootPaths?.[0] ?? rootPath
	const currentPath = selected?.isDirectory ? selected.path : effectiveRootPath

	// Folder creation is impossible where children aren't regular folders: the
	// storage roots (children are drives/hosts) and a network host (children
	// are shares). Anywhere else — Home, inside a drive, inside a share — is fine.
	const canCreateFolderIn = (path: string) =>
		path !== EXTERNAL_STORAGE_PATH && path !== NETWORK_STORAGE_PATH && !isDirectoryANetworkDevice(path)

	const handleNewFolder = () => {
		const parentPath = currentPath
		if (!canCreateFolderIn(parentPath)) return

		const name = t('files-folder')

		const timestamp = new Date().getTime()
		const newFolderItem: FileSystemItem & {isNew: boolean} = {
			name,
			path: parentPath + '/' + name,
			type: 'directory',
			size: 0,
			modified: timestamp,
			operations: [],
			isNew: true,
		}

		setNewFolder(newFolderItem)
		// Clear selection so the parent folder doesn't show selected while editing the new folder
		setSelected(null)
	}

	const newFolderButton = allowNewFolderCreation ? (
		<Button
			variant='default'
			onClick={handleNewFolder}
			disabled={!!newFolder || !canCreateFolderIn(currentPath)}
			// In the header on mobile, beside the footer's buttons otherwise
			size={isMobile ? 'default' : 'dialog'}
			className={isMobile ? '' : 'mr-auto'}
		>
			<FolderPlus className={isMobile ? 'size-4' : 'mr-2 size-4'} />
			{t('files-action.new-folder')}
		</Button>
	) : null

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				// The dialog hears Escape before the new folder's name field can stop it,
				// so while a name is being typed, Escape only cancels the new folder
				onEscapeKeyDown={(e) => {
					if (!newFolder) return
					e.preventDefault()
					setNewFolder(null)
				}}
			>
				<DialogHeader>
					<div className='flex items-center justify-between gap-2'>
						<div className='min-w-0 flex-1'>
							<DialogTitle>{title}</DialogTitle>
							{subtitle ? <div className='mt-1 text-xs text-white/60'>{subtitle}</div> : null}
						</div>
						{/* Show new folder button on mobile in header */}
						{isMobile && newFolderButton}
					</div>
				</DialogHeader>

				{/* Fixed height so the dialog doesn't resize as folders expand */}
				<div className='h-[min(60vh,480px)] overflow-x-hidden overflow-y-auto rounded-xl border border-white/10 bg-white/5 p-2'>
					{/* Optional actions to render in the browser. e.g., "add NAS" button to open the add NAS dialog */}
					{actions ? <div className='flex items-center justify-end'>{actions}</div> : null}

					{/* The tree of files and folders */}
					<DisabledPaths.Provider value={disabledSet}>
						{rootPaths ? (
							<MultiRootTree
								rootPaths={rootPaths}
								expandTo={onOpenPath}
								onSelect={(p, isDirectory) => setSelected({path: p, isDirectory})}
								selectedPath={selected?.path ?? null}
								selectionMode={selectionMode}
								showSizes={showSizes}
								newFolder={newFolder}
								onCancelNewFolder={() => setNewFolder(null)}
								onCreateFolder={(path) => createFolder.mutate({path})}
							/>
						) : (
							<Tree
								initialPath={rootPath}
								listDirectory={listDirectory}
								expandTo={onOpenPath}
								onSelect={(p, isDirectory) => setSelected({path: p, isDirectory})}
								selectedPath={selected?.path ?? null}
								selectionMode={selectionMode}
								showSizes={showSizes}
								newFolder={newFolder}
								onCancelNewFolder={() => setNewFolder(null)}
								onCreateFolder={(path) => createFolder.mutate({path})}
							/>
						)}
					</DisabledPaths.Provider>
				</div>

				<DialogFooter className='mt-4 shrink-0'>
					<Button
						variant='primary'
						size='dialog'
						onClick={() => selected && onSelect?.(selected.path)}
						disabled={!isSelectionValid}
					>
						{finalSelectButtonLabel}
					</Button>
					<Button variant='default' size='dialog' onClick={() => onOpenChange(false)}>
						{t('cancel')}
					</Button>
					{/* Show new folder button on desktop in footer, at the leading edge (last in the reversed row) */}
					{!isMobile && newFolderButton}
				</DialogFooter>
			</DialogContent>
		</Dialog>
	)
}

// Renders multiple root paths as top-level expandable nodes.
// Each root is a synthetic directory entry that the user can expand to browse its contents.
function MultiRootTree({
	rootPaths,
	onSelect,
	selectedPath,
	expandTo,
	selectionMode,
	showSizes,
	newFolder,
	onCancelNewFolder,
	onCreateFolder,
}: {
	rootPaths: string[]
	onSelect: (p: string, isDirectory: boolean) => void
	selectedPath: string | null
	expandTo?: string
	selectionMode: 'folders' | 'files-and-folders'
	showSizes: boolean
	newFolder: (FileSystemItem & {isNew: boolean}) | null
	onCancelNewFolder: () => void
	onCreateFolder: (path: string) => void
}) {
	const roots: FileSystemItem[] = useMemo(
		() =>
			rootPaths.map((p) => ({
				name: p.split('/').filter(Boolean).pop() || p,
				path: p,
				type: 'directory' as const,
				size: 0,
				modified: 0,
				operations: [],
			})),
		[rootPaths],
	)

	return (
		<div className='space-y-1'>
			{roots.map((entry) => (
				<Node
					key={entry.path}
					entry={entry}
					depth={0}
					onSelect={onSelect}
					selectedPath={selectedPath}
					expandTo={expandTo}
					selectionMode={selectionMode}
					showSizes={showSizes}
					newFolder={newFolder}
					onCancelNewFolder={onCancelNewFolder}
					onCreateFolder={onCreateFolder}
				/>
			))}
		</div>
	)
}

// Lists a directory from either the local filesystem or a custom source (e.g. a cloud remote)
function useBrowserListing(path: string, listDirectory?: (path: string) => Promise<FileSystemItem[]>) {
	const custom = useQuery({
		// listDirectory is intentionally not part of the key: with staleTime/gcTime 0 the
		// cache is per-mount, and including the (unstable) function would defeat caching
		// eslint-disable-next-line @tanstack/query/exhaustive-deps
		queryKey: ['mini-browser-custom-listing', path],
		queryFn: () => listDirectory!(path),
		enabled: !!listDirectory,
		staleTime: 0,
		gcTime: 0,
	})
	const local = useListDirectory(path, {enabled: !listDirectory})

	if (listDirectory) {
		return {
			items: custom.data ?? [],
			isLoading: custom.isLoading,
			hasMore: false,
			fetchMoreItems: async () => {},
		}
	}
	return {
		// Disconnected configurations are manageable in Files, but cannot be picked as storage.
		items: (local.listing?.items ?? []).filter((item) => !item.isDisconnected),
		isLoading: local.isLoading,
		hasMore: local.listing?.hasMore ?? false,
		fetchMoreItems: local.fetchMoreItems,
	}
}

// This Tree component renders the root of the tree (top-level nodes). Each Node can expand to show its Subtree.
// This component kicks off the recursive rendering: Tree -> Node -> Subtree -> Node -> ...
function Tree({
	initialPath,
	listDirectory,
	onSelect,
	selectedPath,
	expandTo,
	selectionMode,
	showSizes,
	newFolder,
	onCancelNewFolder,
	onCreateFolder,
}: {
	initialPath: string
	listDirectory?: (path: string) => Promise<FileSystemItem[]>
	onSelect: (p: string, isDirectory: boolean) => void
	selectedPath: string | null
	expandTo?: string
	selectionMode: 'folders' | 'files-and-folders'
	showSizes: boolean
	newFolder: (FileSystemItem & {isNew: boolean}) | null
	onCancelNewFolder: () => void
	onCreateFolder: (path: string) => void
}) {
	const {t} = useTranslation()
	const {items: entries, isLoading} = useBrowserListing(initialPath, listDirectory)

	// Tailored empty state message and icon for known roots
	const emptyStateText = useMemo(() => {
		if (initialPath.startsWith('/Network')) return t('mini-browser.empty-network')
		if (initialPath.startsWith('/External')) return t('mini-browser.empty-external')
		return t('files-empty.directory')
	}, [initialPath])

	const EmptyIcon = useMemo(() => {
		if (initialPath.startsWith('/Network'))
			return (props: {className?: string}) => (
				<img src={activeNasIcon} alt={t('nas')} className={props.className} draggable={false} />
			)
		if (initialPath.startsWith('/External'))
			return (props: {className?: string}) => (
				<img src={externalStorageIcon} alt={t('external-drive')} className={props.className} draggable={false} />
			)
		return EmptyFolderIcon
	}, [initialPath])

	// Check if the new folder should be rendered at this level
	const shouldRenderNewFolder = newFolder && newFolder.path.startsWith(initialPath + '/')
	const newFolderParent = newFolder ? newFolder.path.split('/').slice(0, -1).join('/') : ''
	const isNewFolderAtThisLevel = shouldRenderNewFolder && newFolderParent === initialPath

	return (
		<div className='space-y-1'>
			{/* Only while there is nothing to show: a listing that reads again keeps its rows,
			    and with them the folders opened under it */}
			{isLoading && entries.length === 0 ? (
				<div className='py-6 text-center text-white/60'>{t('files-listing.loading')}</div>
			) : entries.length === 0 && !isNewFolderAtThisLevel ? (
				<div className='mt-28 flex flex-col items-center justify-center gap-3 text-center'>
					<div className='flex flex-col items-center gap-3'>
						<div className='inline-flex size-[60px] items-center justify-center'>
							<EmptyIcon className={'max-h-full max-w-full opacity-40'} />
						</div>
						<div className='w-3/4 text-12 text-white/40'>{emptyStateText}</div>
					</div>
				</div>
			) : (
				<>
					{entries.map((d) => (
						<Node
							key={d.path}
							entry={d}
							// depth=0 means root-level nodes
							depth={0}
							listDirectory={listDirectory}
							onSelect={onSelect}
							selectedPath={selectedPath}
							expandTo={expandTo}
							selectionMode={selectionMode}
							showSizes={showSizes}
							newFolder={newFolder}
							onCancelNewFolder={onCancelNewFolder}
							onCreateFolder={onCreateFolder}
						/>
					))}
					{isNewFolderAtThisLevel && (
						<NewFolderNode
							entry={newFolder}
							depth={0}
							showSizes={showSizes}
							onCancel={onCancelNewFolder}
							onCreate={onCreateFolder}
						/>
					)}
				</>
			)}
		</div>
	)
}

// This is a tree node that renders a single file or folder and, if expanded and it's a directory, its Subtree
function Node({
	entry,
	depth,
	listDirectory,
	onSelect,
	selectedPath,
	expandTo,
	selectionMode,
	showSizes,
	newFolder,
	onCancelNewFolder,
	onCreateFolder,
}: {
	entry: FileSystemItem
	depth: number
	listDirectory?: (path: string) => Promise<FileSystemItem[]>
	onSelect: (p: string, isDirectory: boolean) => void
	selectedPath: string | null
	expandTo?: string
	selectionMode: 'folders' | 'files-and-folders'
	showSizes: boolean
	newFolder: (FileSystemItem & {isNew: boolean}) | null
	onCancelNewFolder: () => void
	onCreateFolder: (path: string) => void
}) {
	const [expanded, setExpanded] = useState(false)
	const userInteractedRef = useRef(false)
	const maxIndentLevels = useMaxIndentLevels(showSizes)

	const toggle = async () => {
		userInteractedRef.current = true
		setExpanded((prev) => !prev)
	}

	// Auto-expand toward target path, but respect user collapse afterwards
	useEffect(() => {
		if (!expandTo) return
		if (userInteractedRef.current) return
		const isSelfOrAncestor = expandTo === entry.path || expandTo.startsWith(entry.path + '/')
		const isDir = entry.type === 'directory'
		if (isSelfOrAncestor && !expanded && isDir) {
			setExpanded(true)
		}
	}, [expandTo, expanded, entry.path, entry.type])

	// Auto-expand when a new folder is being created inside this directory
	useEffect(() => {
		if (!newFolder) return
		const newFolderParent = newFolder.path.split('/').slice(0, -1).join('/')
		const isDir = entry.type === 'directory'
		if (newFolderParent === entry.path && !expanded && isDir) {
			setExpanded(true)
		}
	}, [newFolder, expanded, entry.path, entry.type])

	const isSelected = selectedPath === entry.path
	// TODO: get rid of this, and have the backend return the repository directory as a file type instead
	const isRepositoryDir = entry.type === 'directory' && entry.name === BACKUP_FILE_NAME

	// Every entry allowed by selectionMode can be highlighted; whether the
	// highlight can be confirmed is the top-level selectableFilter's business
	const isSelectable = entry.type === 'directory' || selectionMode === 'files-and-folders'
	const isFaded = !isSelectable && entry.type !== 'directory'
	// One that can't be picked at all, such as a folder already in the list being
	// added to, is dimmed and can't be highlighted. It still opens: what is inside
	// it may be free to pick.
	const isDisabled = useContext(DisabledPaths).has(entry.path)

	const canExpand = entry.type === 'directory' && !isRepositoryDir

	return (
		<div>
			{/* A button, so the picker works from the keyboard: Enter or Space picks the entry,
			    → and ← open and close a folder (the chevron and a double-click do with a mouse) */}
			<button
				type='button'
				aria-pressed={isSelected}
				aria-expanded={canExpand ? expanded : undefined}
				aria-disabled={!isSelectable || isDisabled || undefined}
				className={cn(
					// Inset: the picker's scroll area clips anything outside the rows
					'flex w-full min-w-0 items-center gap-2 rounded-md p-2 text-left outline-hidden focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset',
					isSelected
						? 'border border-brand bg-brand/15'
						: cn('border border-transparent', isDisabled ? 'cursor-default' : 'hover:bg-white/10'),
					isFaded && 'opacity-50',
				)}
				style={{paddingLeft: 8 + Math.min(depth, maxIndentLevels) * INDENT_PER_LEVEL}}
				onClick={() => {
					if (!isSelectable || isDisabled) return
					onSelect(entry.path, entry.type === 'directory')
				}}
				onDoubleClick={() => {
					if (!canExpand) return
					toggle()
				}}
				onKeyDown={(e) => {
					const opens = e.key === 'ArrowRight'
					if (!canExpand || (!opens && e.key !== 'ArrowLeft') || opens === expanded) return
					e.preventDefault()
					toggle()
				}}
			>
				<ChevronRight
					className={cn(
						'size-4 shrink-0 transition-transform',
						expanded && 'rotate-90',
						(isRepositoryDir || entry.type !== 'directory') && 'opacity-0',
					)}
					onClick={(e) => {
						e.stopPropagation()
						if (isRepositoryDir || entry.type !== 'directory') return
						toggle()
					}}
				/>
				{/* The chevron keeps its strength on a dimmed row: it is what still works there */}
				<FileItemIcon item={entry} className={cn('size-5', isDisabled && 'opacity-50')} />
				<span className={cn('min-w-0 flex-1 truncate text-sm', isDisabled && 'opacity-50')} title={entry.path}>
					{depth > maxIndentLevels ? formatCompactPath(entry.path, PATH_ANCESTORS_TO_SHOW) : entry.name}
				</span>
				{/* Folder sizes come from the index, so one that isn't indexed yet says
				    nothing, and neither does anything empty */}
				{showSizes && !!entry.size && (
					<span className={cn('shrink-0 text-12 text-white/60 tabular-nums', isDisabled && 'opacity-50')}>
						{formatFilesystemSize(entry.size)}
					</span>
				)}
			</button>
			{expanded && entry.type === 'directory' && !isRepositoryDir && (
				<Subtree
					path={entry.path}
					depth={depth + 1}
					listDirectory={listDirectory}
					onSelect={onSelect}
					selectedPath={selectedPath}
					expandTo={expandTo}
					selectionMode={selectionMode}
					showSizes={showSizes}
					newFolder={newFolder}
					onCancelNewFolder={onCancelNewFolder}
					onCreateFolder={onCreateFolder}
				/>
			)}
		</div>
	)
}

// The Subtree renders the children of a directory (recursively)
function Subtree({
	path,
	depth,
	listDirectory,
	onSelect,
	selectedPath,
	expandTo,
	selectionMode,
	showSizes,
	newFolder,
	onCancelNewFolder,
	onCreateFolder,
}: {
	path: string
	depth: number
	listDirectory?: (path: string) => Promise<FileSystemItem[]>
	onSelect: (p: string, isDirectory: boolean) => void
	selectedPath: string | null
	expandTo?: string
	selectionMode: 'folders' | 'files-and-folders'
	showSizes: boolean
	newFolder: (FileSystemItem & {isNew: boolean}) | null
	onCancelNewFolder: () => void
	onCreateFolder: (path: string) => void
}) {
	const {t} = useTranslation()
	const {items: children, isLoading, hasMore, fetchMoreItems} = useBrowserListing(path, listDirectory)

	// Visual indentation for the Subtree
	// We need less indentation for mobile devices so the tree doesn't get too wide and become unreadable
	const maxIndentLevels = useMaxIndentLevels(showSizes)
	const leftPad = 8 + Math.min(depth, maxIndentLevels) * INDENT_PER_LEVEL
	const folderName = useMemo(() => path.split('/').filter(Boolean).pop() || '/', [path])

	const [isLoadingMore, setIsLoadingMore] = useState(false)

	// Check if the new folder should be rendered at this level
	const newFolderParent = newFolder ? newFolder.path.split('/').slice(0, -1).join('/') : ''
	const isNewFolderAtThisLevel = newFolder && newFolderParent === path

	return (
		<div className='mt-1 space-y-1'>
			{/* Loading row while children are fetched. Local listings resolve near
			    instantly, but a custom source (e.g. a cloud remote) can take a while */}
			{isLoading && children.length === 0 && (
				<div className='flex items-center gap-2 rounded-md p-2' style={{paddingLeft: leftPad}}>
					{/* Invisible chevron spacer so the row aligns with sibling entries */}
					<ChevronRight className='size-4 shrink-0 opacity-0' />
					<Loader2 className='size-3 shrink-0 animate-spin opacity-60' />
					<span className='text-sm text-white/40'>{t('files-listing.loading')}</span>
				</div>
			)}
			{children.map((c) => (
				<Node
					key={c.path}
					entry={c}
					depth={depth}
					listDirectory={listDirectory}
					onSelect={onSelect}
					selectedPath={selectedPath}
					expandTo={expandTo}
					selectionMode={selectionMode}
					showSizes={showSizes}
					newFolder={newFolder}
					onCancelNewFolder={onCancelNewFolder}
					onCreateFolder={onCreateFolder}
				/>
			))}
			{isNewFolderAtThisLevel && (
				<NewFolderNode
					entry={newFolder}
					depth={depth}
					showSizes={showSizes}
					onCancel={onCancelNewFolder}
					onCreate={onCreateFolder}
				/>
			)}
			{/* We render the "Load more" control when listing is paginated */}
			{!isLoading && children.length > 0 && hasMore && (
				<button
					type='button'
					onClick={async () => {
						if (isLoadingMore) return
						setIsLoadingMore(true)
						try {
							await fetchMoreItems()
						} finally {
							setIsLoadingMore(false)
						}
					}}
					className='flex w-full items-center gap-2 rounded-md p-2 text-sm text-white/80 hover:bg-white/10'
					style={{paddingLeft: leftPad}}
					aria-label={t('mini-browser.load-more-in-folder', {name: folderName})}
				>
					{isLoadingMore ? <Loader2 className='size-3 animate-spin opacity-70' /> : null}
					<span>
						{isLoadingMore ? t('mini-browser.loading-more') : t('mini-browser.load-more')}
						<span className='text-white/60'> · {folderName}</span>
					</span>
				</button>
			)}
		</div>
	)
}

// NewFolderNode renders an inline editable input for creating a new folder
function NewFolderNode({
	entry,
	depth,
	showSizes,
	onCancel,
	onCreate,
}: {
	entry: FileSystemItem & {isNew: boolean}
	depth: number
	showSizes: boolean
	onCancel: () => void
	onCreate: (path: string) => void
}) {
	const [name, setName] = useState(entry.name)
	const inputRef = useRef<HTMLInputElement>(null)
	const maxIndentLevels = useMaxIndentLevels(showSizes)

	useEffect(() => {
		const timer = setTimeout(() => {
			if (inputRef.current) {
				inputRef.current.focus()
				inputRef.current.select()
			}
		}, 100)
		return () => clearTimeout(timer)
	}, [])

	const handleSubmit = () => {
		const trimmedName = name.trim()
		if (!trimmedName) {
			onCancel()
			return
		}

		const parentPath = entry.path.split('/').slice(0, -1).join('/')
		const fullPath = `${parentPath}/${trimmedName}`
		onCreate(fullPath)
	}

	const handleKeyDown = (e: React.KeyboardEvent) => {
		if (e.key === 'Enter') {
			e.preventDefault()
			e.stopPropagation()
			handleSubmit()
		}
		if (e.key === 'Escape') {
			e.preventDefault()
			e.stopPropagation()
			onCancel()
		}
	}

	const handleBlur = () => {
		handleSubmit()
	}

	return (
		<div>
			<div
				className={cn('flex min-w-0 items-center gap-2 rounded-md border border-brand bg-brand/15 p-2')}
				style={{paddingLeft: 8 + Math.min(depth, maxIndentLevels) * INDENT_PER_LEVEL}}
			>
				<ChevronRight className='size-4 shrink-0 opacity-0' />
				<FileItemIcon item={entry} className='size-5' />
				<input
					ref={inputRef}
					type='text'
					value={name}
					onChange={(e) => setName(e.target.value)}
					onKeyDown={handleKeyDown}
					onBlur={handleBlur}
					onClick={(e) => e.stopPropagation()}
					onDoubleClick={(e) => e.stopPropagation()}
					className='min-w-0 flex-1 truncate bg-transparent text-sm outline-hidden'
				/>
			</div>
		</div>
	)
}
