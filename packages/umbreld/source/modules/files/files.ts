/**
 * Note: ext4 Filesystem Directory Entry Limit
 * ------------------------------------------
 * The current ext4 filesystem in umbrelOS is created with the `dir_index` feature
 * enabled (for faster name lookups in large directories), but *without* the `large_dir`
 * feature enabled (which would increase the limit on the number of files per directory).
 * See https://man7.org/linux/man-pages/man5/ext4.5.html
 *
 * Without `large_dir`, the `dir_index` hash tree has a limited depth, restricting the number of entries
 * in a single directory. In testing, the limit is on the order of a few hundreds of thousands, but not millions, of files.
 *
 * Exceeding this limit will cause file creation/write errors, visible in `dmesg` as:
 *   `EXT4-fs warning ... ext4_dx_add_entry: Directory ... index full, reach max htree level`
 *   `EXT4-fs warning ... ext4_dx_add_entry: Large directory feature is not enabled...`
 * It stems from the `dir_index` htree reaching its maximum depth without `large_dir`.
 */

import nodePath from 'node:path'
import {createHash, randomUUID} from 'node:crypto'
import type {BigIntStats, Stats} from 'node:fs'
import {constants, link, lstat, open, realpath, rename, statfs, unlink, type FileHandle} from 'node:fs/promises'

import fse from 'fs-extra'
import {$, execa} from 'execa'
import {minimatch} from 'minimatch'
import isValidFilename from 'valid-filename'
import pRetry from 'p-retry'
import PQueue from 'p-queue'

import {copyWithProgress} from '../utilities/copy-with-progress.ts'
import getLiveDirectorySize from '../utilities/get-directory-size.ts'
import {holdDirectory, holdDirectoryMaking, type HeldDirectory} from '../utilities/held-directory.ts'
import {sandboxed} from '../utilities/sandbox.ts'

import {getDiskUsageByPath} from '../system/system.ts'

import Watcher from './watcher.ts'
import Recents from './recents.ts'
import Favorites from './favorites.ts'
import Archive from './archive.ts'
import Thumbnails from './thumbnails.ts'
import Samba from './samba.ts'
import ExternalStorage from './external-storage.ts'
import NetworkStorage from './network-storage.ts'
import Search from './search.ts'
import MemberShares from './member-shares.ts'
import CloudManager, {
	cloudDestinationDetails,
	cloudDestinationPath,
	type SharedDestinationDeleteCandidate,
} from './cloud.ts'
import {CLOUD_DESTINATION_MISSING_ERROR, isOsJunkBasename, type DestinationRef} from './cloud-types.ts'
import FileIndex, {type FileIndexRoot} from './file-index.ts'
import type {PublishedFileRevision} from './file-index-enrichment.ts'
import {lookupMimeType} from './mime.ts'

import type Umbreld from '../../index.ts'
import {OWNER_USER_ID} from '../user/constants.ts'

const ALL_OPERATIONS = [
	'copy',
	'move',
	'rename',
	'trash',
	'restore',
	'delete',
	'favorite',
	'unarchive',
	'share',
	'writable',
] as const

type FileOperation = (typeof ALL_OPERATIONS)[number]

export type File = {
	name: string
	path: string
	type: string
	size?: number
	modified: number
	operations: FileOperation[]
	thumbnail?: string
}

type DirectoryListing = File & {
	files: File[]
	truncatedAt?: number
}

export type AuthorizedReadFile = {
	handle: FileHandle
	stats: BigIntStats
	virtualPath: string
	systemPath: string
	name: string
}

// The entry at a virtual path, named through the directory it is in, which
// umbreld holds open: see HeldDirectory
export type HeldEntry = Awaited<ReturnType<Files['holdEntry']>>

type Trashmeta = {
	path: string
}

type TrashClaimManifest = {
	version: 1
	originalSystemPath: string
	revision: PublishedFileRevision
}

type RecoveredTrashClaim = {
	sourceSystemPath: string
	destinationSystemPath: string
	manifestSystemPath: string
}

type PublishedRevisionClaim = {
	claimSystemPath: string
	manifestSystemPath: string
}

// The filesystems that can copy a file by sharing its blocks: ZFS and Btrfs,
// as statfs() names them
const REFLINK_FILESYSTEMS = new Set([0x2fc12fc1, 0x9123683e])

const TRASH_CLAIM_SUFFIX = '.umbrel-trash'
const TRASH_CLAIM_MANIFEST_SUFFIX = `.json${TRASH_CLAIM_SUFFIX}`
const MAX_TRASH_CLAIM_MANIFEST_BYTES = 16 * 1024

type BaseDirectory = '/Home' | '/Trash' | '/Apps' | '/Machines' | '/External' | '/Backups' | '/Network'

export type ViewPreferences = {
	view: 'icons' | 'list'
	sortBy: 'name' | 'type' | 'modified' | 'size'
	sortOrder: 'ascending' | 'descending'
}

const DEFAULT_VIEW_PREFERENCES: ViewPreferences = {
	view: 'list',
	sortBy: 'name',
	sortOrder: 'ascending',
}

type OperationProgress = {
	id: string
	type: 'copy' | 'move'
	// The account that started the operation, so progress is only reported back to them
	userId: string
	file: File
	destinationPath: string
	appId?: string
	percent: number
	bytesPerSecond: number
	secondsRemaining?: number
}

export type OperationsInProgress = OperationProgress[]

export type RewindRestoreWorkItem = {
	path: string
	toDirectory: string
	collision: 'error' | 'replace' | 'keep-both'
}

export default class Files {
	#umbreld: Umbreld
	logger: Umbreld['logger']
	baseDirectories: Map<string, string>
	trashMetaDirectory: string
	fileOwner = {userId: 1000, groupId: 1000}
	maxDirectoryListing = 10000
	// Files visibility is intentionally narrower than Cloud's OS-junk filter.
	hiddenFiles = ['.DS_Store', '.directory', '.umbrel-watcher-health-check']
	hiddenExtensions = ['.umbrel-upload', '.umbrel-trash']
	operationsInProgress: OperationsInProgress = []
	#trashClaimQueue = new PQueue({concurrency: 1})
	fileIndex: FileIndex
	watcher: Watcher
	recents: Recents
	favorites: Favorites
	archive: Archive
	thumbnails: Thumbnails
	samba: Samba
	externalStorage: ExternalStorage
	networkStorage: NetworkStorage
	search: Search
	memberShares: MemberShares
	cloud: CloudManager

	constructor(umbreld: Umbreld) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(name.toLowerCase())

		this.baseDirectories = new Map<BaseDirectory, string>([
			['/Home', `${umbreld.dataDirectory}/home`],
			['/Trash', `${umbreld.dataDirectory}/trash`],
			['/Apps', `${umbreld.dataDirectory}/app-data`],
			['/Machines', `${umbreld.dataDirectory}/machines`],
			['/External', `${umbreld.dataDirectory}/external`],
			['/Backups', `${umbreld.dataDirectory}/backups`],
			['/Network', `${umbreld.dataDirectory}/network`],
		])

		this.fileIndex = new FileIndex({
			dataDirectory: umbreld.dataDirectory,
			logger: umbreld.logger.createChildLogger('files:file-index'),
			hiddenFiles: this.hiddenFiles,
			hiddenExtensions: this.hiddenExtensions,
			release: umbreld.version,
			onPhotosChange: (accountIds, only) =>
				this.#umbreld.eventBus.emit('photos:change', {accountIds, ...(only ? {only} : {})}),
			onPhotosIndexingProgress: (progress) => {
				for (const update of progress) this.#umbreld.eventBus.emit('photos:indexing-progress', update)
			},
		})
		this.watcher = new Watcher(umbreld, {
			paths: this.#staticIndexRoots()
				.filter(({scanEnabled}) => scanEnabled !== false)
				.map(({virtualPath}) => virtualPath),
			onChangeBatch: (virtualPath, events) => this.fileIndex.noteWatcherChanges(virtualPath, events),
			onRestart: () => this.fileIndex.scheduleFullReconciliation('watcher-restarted'),
		})
		this.recents = new Recents(umbreld)
		this.favorites = new Favorites(umbreld)
		this.archive = new Archive(umbreld)
		this.thumbnails = new Thumbnails(umbreld)
		this.samba = new Samba(umbreld)
		this.externalStorage = new ExternalStorage(umbreld)
		this.networkStorage = new NetworkStorage(umbreld)
		this.search = new Search(umbreld)
		this.memberShares = new MemberShares(umbreld)
		this.cloud = new CloudManager({
			umbreld,
			resolveDestination: (destination, userId, options) =>
				this.resolveStorageDestination(destination, userId, options),
			holdDestination: (destination, userId) => this.holdDirectory(cloudDestinationPath(destination, userId), userId),
			onActivity: (userId, activity) => this.#umbreld.eventBus.emit('files:cloud-progress', {userId, activity}),
		})

		// TODO: This should really be in a proper DB, refactor this once we've moved to SQLite
		this.trashMetaDirectory = `${umbreld.dataDirectory}/trash-meta`
	}

	async start() {
		this.logger.log('Starting files')

		// Ensure all base directories exist. Create them on their system paths
		// directly rather than via createDirectory(): the /External, /Backups and
		// /Network roots are read-only in the virtual filesystem, so its
		// permission checks would refuse to create them.
		await Promise.all(
			[...this.baseDirectories].map(async ([virtualPath, systemPath]) => {
				try {
					await fse.ensureDir(systemPath)
					await this.chownSystemPath(systemPath).catch(() => {})
				} catch (error) {
					this.logger.error(`Failed to ensure directory '${virtualPath}' exists`, error)
				}
			}),
		)

		// Ensure the trash meta directory exists
		await fse.ensureDir(this.trashMetaDirectory).catch((error) => {
			this.logger.error(`Failed to ensure directory ${this.trashMetaDirectory} exists`, error)
		})
		await this.chownSystemPath(this.trashMetaDirectory)

		// Do any required one time setup tasks.
		await this.firstRun()

		// FileIndex and Watcher share one root model so their scopes cannot drift.
		const memberRoots = (await this.#umbreld.user.listMembers()).flatMap(({id}) => this.#memberIndexRoots(id))
		await this.fileIndex.setRoots([...this.#staticIndexRoots(), ...memberRoots])
		for (const {virtualPath} of memberRoots) await this.watcher.addPath(virtualPath)

		// The index opens in its own worker and that can take a long time, so nothing
		// else in Files waits for it. Until it's ready it keeps the roots and the
		// request to start background reconciliation, and the reconciliation it runs
		// once open picks up any changes the watcher saw in the meantime. Recovering
		// trash claims records moves in the index, so that waits for it.
		void this.fileIndex
			.start()
			.then(() =>
				this.recoverTrashClaims().catch((error) =>
					this.logger.error('Failed to recover interrupted revision-checked file operations', error),
				),
			)

		// Start submodules
		await this.watcher.start().catch((error) => this.logger.error(`Failed to start watcher`, error))
		this.fileIndex.startBackgroundReconciliation()
		await this.samba.start().catch((error) => this.logger.error(`Failed to start samba`, error))
		await this.memberShares.start().catch((error) => this.logger.error(`Failed to start member shares`, error))
		await this.externalStorage.start().catch((error) => this.logger.error(`Failed to start external storage`, error))
		await this.networkStorage.start().catch((error) => this.logger.error(`Failed to start network storage`, error))
		await this.favorites.start().catch((error) => this.logger.error(`Failed to start favorites`, error))
		await this.thumbnails.start().catch((error) => this.logger.error(`Failed to start thumbnails`, error))
		await this.cloud.start({background: true}).catch((error) => this.logger.error(`Failed to start cloud`, error))
	}

	async firstRun() {
		// Check if we've already setup favorites
		const isFavoritesInitialized = (await this.#umbreld.store.get('files.favorites')) === undefined
		if (!isFavoritesInitialized) return

		// Initialize default favorites
		const defaultFavourites = ['/Home/Downloads', '/Home/Documents', '/Home/Photos', '/Home/Videos']
		for (const favorite of defaultFavourites) {
			await this.createDirectory(favorite).catch((error) =>
				this.logger.error(`Failed to ensure directory '${favorite}' exists`, error),
			)
			await this.favorites
				.addFavorite(favorite)
				.catch((error) => this.logger.error(`Failed to initialize favorite '${favorite}'`, error))
		}
	}

	async stop() {
		this.logger.log('Stopping files')

		// Stop submodules
		await this.cloud.stop().catch((error) => this.logger.error(`Failed to stop cloud`, error))
		await this.favorites.stop().catch((error) => this.logger.error(`Failed to stop favorites`, error))
		await this.thumbnails.stop().catch((error) => this.logger.error(`Failed to stop thumbnails`, error))
		await this.externalStorage.stop().catch((error) => this.logger.error(`Failed to stop external storage`, error))
		await this.networkStorage.stop().catch((error) => this.logger.error(`Failed to stop network storage`, error))
		await this.memberShares.stop().catch((error) => this.logger.error(`Failed to stop member shares`, error))
		await this.samba.stop().catch((error) => this.logger.error(`Failed to stop samba`, error))
		await this.watcher.stop().catch((error) => this.logger.error(`Failed to stop watcher`, error))
		await this.fileIndex.stop().catch((error) => this.logger.error(`Failed to stop file index`, error))
	}

	// The trash metadata directory for a given user
	trashMetaDirectoryForUser(userId: string): string {
		if (userId === OWNER_USER_ID) return this.trashMetaDirectory
		return `${this.#umbreld.dataDirectory}/members/${userId}/trash-meta`
	}

	// The virtual trash root for a given user (owner: /Trash, member: /Users/<slug>/Trash)
	trashRootForUser(userId: string): string {
		return userId === OWNER_USER_ID ? '/Trash' : `/Users/${userId}/Trash`
	}

	// Create a member's home + trash directories with the default skeleton.
	// Operates on physical paths directly since this is trusted setup code.
	async createMemberDirectories(slug: string) {
		if (slug === OWNER_USER_ID) throw new Error('Refusing to create member directories for the owner')
		const home = this.#memberHomeDirectory(slug)
		const trash = this.#memberTrashDirectory(slug)
		const trashMeta = this.trashMetaDirectoryForUser(slug)
		const skeleton = ['Downloads', 'Documents', 'Photos', 'Videos'].map((folder) => nodePath.join(home, folder))
		for (const directory of [home, trash, trashMeta, ...skeleton]) {
			await fse.ensureDir(directory)
			await this.chownSystemPath(directory).catch(() => {})
		}
		for (const root of this.#memberIndexRoots(slug)) {
			await this.watcher.addPath(root.virtualPath)
			await this.fileIndex
				.addRoot(root)
				.catch((error) => this.logger.error(`Failed to index member root '${root.virtualPath}'`, error))
		}
	}

	// Delete a member's entire directory tree (called on user deletion)
	async deleteMemberDirectories(slug: string) {
		if (slug === OWNER_USER_ID) throw new Error('Refusing to delete member directories for the owner')
		for (const {virtualPath} of this.#memberIndexRoots(slug)) {
			await this.watcher.removePath(virtualPath)
			await this.fileIndex
				.removeRoot(virtualPath)
				.catch((error) => this.logger.error(`Failed to remove member root '${virtualPath}' from the index`, error))
		}
		await fse.remove(`${this.#umbreld.dataDirectory}/members/${slug}`)
	}

	#staticIndexRoots(): FileIndexRoot[] {
		return [
			{
				virtualPath: '/Home',
				systemPath: this.getBaseDirectory('/Home'),
				ownerId: OWNER_USER_ID,
				kind: 'home',
				searchEnabled: true,
			},
			{
				virtualPath: '/Trash',
				systemPath: this.getBaseDirectory('/Trash'),
				ownerId: OWNER_USER_ID,
				kind: 'trash',
				searchEnabled: false,
			},
			{
				virtualPath: '/Apps',
				systemPath: this.getBaseDirectory('/Apps'),
				ownerId: OWNER_USER_ID,
				kind: 'apps',
				searchEnabled: false,
				// App runtimes can contain millions of rapidly changing entries.
				// Keep only on-demand thumbnail entries, as for external storage.
				scanEnabled: false,
			},
			{
				virtualPath: '/Machines',
				systemPath: this.getBaseDirectory('/Machines'),
				ownerId: OWNER_USER_ID,
				kind: 'machines',
				searchEnabled: false,
				// Running machines rewrite their large disk images continuously, so
				// watching this root only generates churn. Machines reports its own
				// storage usage, so keep only on-demand thumbnail entries, as for /Apps.
				scanEnabled: false,
			},
			{
				virtualPath: '/External',
				systemPath: this.getBaseDirectory('/External'),
				ownerId: OWNER_USER_ID,
				kind: 'apps',
				searchEnabled: false,
				scanEnabled: false,
			},
			{
				virtualPath: '/Backups',
				systemPath: this.getBaseDirectory('/Backups'),
				ownerId: OWNER_USER_ID,
				kind: 'apps',
				searchEnabled: false,
				scanEnabled: false,
			},
			{
				virtualPath: '/Network',
				systemPath: this.getBaseDirectory('/Network'),
				ownerId: OWNER_USER_ID,
				kind: 'apps',
				searchEnabled: false,
				scanEnabled: false,
			},
		]
	}

	#memberIndexRoots(slug: string): FileIndexRoot[] {
		return [
			{
				virtualPath: `/Users/${slug}`,
				systemPath: this.#memberHomeDirectory(slug),
				ownerId: slug,
				kind: 'home',
				searchEnabled: true,
			},
			{
				virtualPath: `/Users/${slug}/Trash`,
				systemPath: this.#memberTrashDirectory(slug),
				ownerId: slug,
				kind: 'trash',
				searchEnabled: false,
			},
		]
	}

	// Typesafe wrapper to get the system path of an owner base directory
	getBaseDirectory(virtualPath: BaseDirectory) {
		const path = this.baseDirectories.get(virtualPath)
		if (!path) throw new Error(`[base-directory-not-found] ${virtualPath}`)
		return path
	}

	isCloudPathOverlap(virtualPath: string) {
		const path = normalizePath(virtualPath)
		return this.cloud.getDestinationPaths().some((destinationPath) => pathsOverlap(path, destinationPath))
	}

	isCloudDestinationOrDescendant(virtualPath: string) {
		const path = normalizePath(virtualPath)
		return this.cloud
			.getDestinationPaths()
			.some((destinationPath) => path === destinationPath || path.startsWith(`${destinationPath}/`))
	}

	// Cloud destinations are indexed across every account, so request paths must
	// be authorized before consulting that index. Otherwise a Cloud-specific
	// response would reveal that another account configured the supplied path.
	async assertCloudMutablePath(virtualPath: string, userId: string) {
		await this.virtualToSystemPath(virtualPath, userId)
		if (this.isCloudPathOverlap(virtualPath)) throw new Error('[cloud-read-only]')
	}

	// Resolve a user-selected Files path into a stable storage reference. The
	// filesystem/share identity lets long-lived features distinguish a mounted
	// destination from the stale directory left behind when storage is removed.
	async getStorageDestination(virtualPath: string, userId: string): Promise<DestinationRef> {
		const path = normalizePath(virtualPath)
		await this.virtualToSystemPath(path, userId)

		const ownerId = this.ownerOfPath(path)
		if (ownerId === userId) {
			const homeRoot = userId === OWNER_USER_ID ? '/Home' : `/Users/${userId}`
			const memberTrashRoot = `${homeRoot}/Trash`
			if (
				path.startsWith(`${homeRoot}/`) &&
				(userId === OWNER_USER_ID || (path !== memberTrashRoot && !path.startsWith(`${memberTrashRoot}/`)))
			) {
				return {path}
			}
		}

		if (path.startsWith('/External/')) {
			const partitions = (await this.externalStorage.getMountedExternalDevices()).flatMap((device) => device.partitions)
			const partition = partitions.find(({mountpoints}) =>
				mountpoints.some((mountPath) => path === mountPath || path.startsWith(`${mountPath}/`)),
			)
			if (partition?.filesystemUuid) {
				const destination = {path, filesystemUuid: partition.filesystemUuid}
				cloudDestinationPath(destination, userId)
				return destination
			}
		}

		if (path.startsWith('/Network/')) {
			const share = (await this.networkStorage.getShareInfo()).find(
				(candidate) =>
					candidate.isMounted && (path === candidate.mountPath || path.startsWith(`${candidate.mountPath}/`)),
			)
			if (share) {
				const destination = {
					path,
					host: share.host,
					share: share.share,
				}
				cloudDestinationPath(destination, userId)
				return destination
			}
		}

		throw new Error('[cloud-invalid-destination]')
	}

	// Resolve filesystem support by stable UUID rather than a user-facing mount
	// path. A drive reconnect can reclaim the same label, while the UUID proves
	// that this is still the partition selected for the app-data move.
	async getExternalStorageFilesystemType(filesystemUuid: string) {
		const partitions = (await this.externalStorage.getMountedExternalDevices()).flatMap((device) => device.partitions)
		return partitions.find((partition) => partition.filesystemUuid === filesystemUuid)?.filesystemType.toLowerCase()
	}

	async resolveStorageDestination(
		destination: DestinationRef,
		userId: string,
		{
			requireEmpty = false,
			allowMissing = false,
		}: {
			requireEmpty?: boolean
			allowMissing?: boolean
			checkOnly?: boolean
		} = {},
	) {
		const details = cloudDestinationDetails(destination, userId)
		const virtualPath = details.path
		let virtualMountPath: string | undefined

		if (details.kind === 'external') {
			virtualMountPath = details.mountPath
			const systemMountPath = this.virtualToSystemPathUnsafe(virtualMountPath)
			if (!(await isExternalFilesystemMountedAt(details.filesystemUuid, systemMountPath))) {
				throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
			}
		} else if (details.kind === 'network') {
			virtualMountPath = details.mountPath
			const share = (await this.networkStorage.getShareInfo()).find(
				(candidate) =>
					candidate.mountPath === details.mountPath &&
					candidate.host === details.host &&
					candidate.share === details.share &&
					candidate.isMounted,
			)
			if (!share) throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
			if (!(await isMountpoint(this.virtualToSystemPathUnsafe(virtualMountPath)))) {
				throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
			}
		}

		const systemPath = await this.virtualToSystemPath(virtualPath, userId)
		let destinationStats: Stats
		try {
			destinationStats = await fse.lstat(systemPath)
		} catch (error) {
			if (allowMissing && (error as NodeJS.ErrnoException).code === 'ENOENT') return systemPath
			throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
		}
		if (!destinationStats.isDirectory()) throw new Error('[cloud-invalid-destination]')

		const canonicalPath = await realpath(systemPath).catch(() => {
			throw new Error('[cloud-invalid-destination]')
		})
		if (canonicalPath !== nodePath.resolve(systemPath)) throw new Error('[cloud-invalid-destination]')

		if (virtualMountPath) {
			try {
				const mountStats = await fse.lstat(this.virtualToSystemPathUnsafe(virtualMountPath))
				const dataDirectoryStats = await fse.lstat(this.#umbreld.dataDirectory)
				if (mountStats.dev !== destinationStats.dev || destinationStats.dev === dataDirectoryStats.dev) {
					throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
				}
			} catch {
				throw new Error(CLOUD_DESTINATION_MISSING_ERROR)
			}
		}

		if (requireEmpty && (await fse.readdir(systemPath)).some((name) => !isOsJunkBasename(name))) {
			throw new Error('[cloud-destination-not-empty]')
		}
		if (requireEmpty) {
			const probePath = nodePath.join(systemPath, `.umbrel-cloud-probe-${randomUUID()}`)
			try {
				await execa('mkdir', ['--', probePath], {uid: this.fileOwner.userId, gid: this.fileOwner.groupId})
				await execa('rmdir', ['--', probePath], {uid: this.fileOwner.userId, gid: this.fileOwner.groupId})
			} catch {
				await fse.rmdir(probePath).catch(() => {})
				throw new Error('[cloud-destination-not-writable]')
			}
		}
		return systemPath
	}

	// Creates a new directory at the given virtual path and reports whether this
	// exact call created it.
	async createDirectory(virtualPath: string, userId: string = OWNER_USER_ID) {
		virtualPath = normalizePath(virtualPath)
		if (isMemberTrashRoot(virtualPath)) throw new Error('[operation-not-allowed]')
		const path = await this.virtualToSystemPath(virtualPath, userId)
		if ((await fse.lstat(path).catch(() => undefined))?.isDirectory()) return {created: false as const}
		if (this.isCloudPathOverlap(virtualPath)) throw new Error('[cloud-read-only]')

		// Check if operation is allowed
		const targetAllowedOperations = await this.getAllowedOperations(virtualPath, userId)
		if (!targetAllowedOperations.includes('writable')) throw new Error('[operation-not-allowed]')

		const containingDirectory = nodePath.dirname(virtualPath)
		const containingDirectoryAllowedOperations = await this.getAllowedOperations(containingDirectory, userId)
		if (!containingDirectoryAllowedOperations.includes('writable')) throw new Error('[operation-not-allowed]')

		// Create the directory
		const failed = (error: unknown): never => {
			const code = (error as NodeJS.ErrnoException).code
			if (code === 'ENOENT') throw new Error('[parent-not-exist]')
			if (code === 'ENOTDIR') throw new Error('[parent-not-directory]')
			throw new Error(`[mkdir-failed] ${(error as Error)?.message}`)
		}
		await using entry = await this.holdEntry(virtualPath, userId).catch(failed)
		try {
			await fse.mkdir(entry.path)
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code === 'EEXIST' && (await fse.lstat(entry.path).catch(() => undefined))?.isDirectory()) {
				return {created: false as const}
			}
			failed(error)
		}

		// Set owner to the umbrel user
		// We do nothing on fail because this isn't supported on all filesystems.
		// e.g this is expected to throw on external exFAT drives.
		await this.chownSystemPath(entry.path).catch(() => {})

		const {dev: device, ino: inode, birthtimeMs} = await fse.lstat(entry.path)
		this.#updateFileIndex(`create '${path}'`, () => this.fileIndex.reconcileCreatedDirectory(path))
		return {created: true as const, identity: {device, inode, birthtimeMs}}
	}

	// Removes a directory only when it is still the empty directory created by
	// the caller's earlier createDirectory() request.
	async cleanupCreatedDirectory(
		virtualPath: string,
		identity: {device: number; inode: number; birthtimeMs: number},
		userId: string = OWNER_USER_ID,
	) {
		virtualPath = normalizePath(virtualPath)
		await this.assertCloudMutablePath(virtualPath, userId)

		const allowedOperations = await this.getAllowedOperations(virtualPath, userId)
		if (!allowedOperations.includes('trash') && !allowedOperations.includes('delete')) {
			throw new Error('[operation-not-allowed]')
		}

		const path = await this.virtualToSystemPath(virtualPath, userId)
		try {
			await using entry = await this.holdEntry(virtualPath, userId)
			const stats = await fse.lstat(entry.path)
			if (
				!stats.isDirectory() ||
				stats.dev !== identity.device ||
				stats.ino !== identity.inode ||
				stats.birthtimeMs !== identity.birthtimeMs
			) {
				return false
			}
			await fse.rmdir(entry.path)
			this.#updateFileIndex(`remove '${path}'`, () => this.fileIndex.removePath(path))
			return true
		} catch (error) {
			const code = (error as NodeJS.ErrnoException).code
			if (code === 'ENOENT' || code === 'ENOTEMPTY' || code === 'EEXIST') return false
			throw error
		}
	}

	// Set owner of system path to umbrel user. A link is handed over itself,
	// never what it points to.
	async chownSystemPath(systemPath: string) {
		await fse.lchown(systemPath, this.fileOwner.userId, this.fileOwner.groupId)
	}

	// Gets file status given a system path.
	// We use a system path here because everywhere we call this
	// we already have a system path so we know it's safe. Also
	// converting a system path back into a virtual path for the
	// return value is cheap but converting a virtual path into a
	// system path is expensive and we call this on every file in
	// a directory.
	//
	// A request passes `heldPath`, the same entry named through the directory
	// it holds open, which is where the entry is then read.
	async status(
		systemPath: string,
		userId: string = OWNER_USER_ID,
		{
			includeIndexedDirectorySize = true,
			heldPath = systemPath,
		}: {includeIndexedDirectorySize?: boolean; heldPath?: string} = {},
	): Promise<File> {
		// Get the path and filename
		const path = this.systemToVirtualPath(systemPath)
		const name = nodePath.basename(path)

		// Get stats, operations, and thumbnail concurrently
		// This will ensure that we complete these as fast as the slowest operation
		const [stats, operations, thumbnail] = await Promise.all([
			// We use lstat to ensure we don't follow symlinks
			fse.lstat(heldPath),

			// Get the allowed operations for the requesting user
			this.getAllowedOperations(path, userId),

			// Get the thumbnail for supported file types only if the thumbnail already exists (does not generate a missing thumbnail)
			this.thumbnails.getExistingThumbnail(systemPath).catch(() => undefined),
		])

		// Get the type
		let type
		if (stats.isDirectory()) type = 'directory'
		else if (stats.isSymbolicLink()) type = 'symbolic-link'
		else if (stats.isSocket()) type = 'socket'
		else if (stats.isBlockDevice()) type = 'block-device'
		else if (stats.isCharacterDevice()) type = 'character-device'
		else if (stats.isFIFO()) type = 'fifo'
		else type = lookupMimeType(name) || 'application/octet-stream'

		// Get the size in bytes
		let size: number | undefined = stats.size
		if (type === 'directory') {
			size = undefined
			if (includeIndexedDirectorySize) {
				const [indexed] = await this.fileIndex.directorySizes([path]).catch(() => [])
				if (indexed?.virtualPath === path) size = indexed.size
			}
		}

		// Get the modified time
		const modified = stats.mtime.getTime()

		return {
			name,
			path,
			type,
			size,
			modified,
			operations,
			thumbnail,
		}
	}

	// Gets file status given a virtual path, for a request made by `userId`
	async statusOf(
		virtualPath: string,
		userId: string,
		{includeIndexedDirectorySize}: {includeIndexedDirectorySize?: boolean} = {},
	) {
		await using entry = await this.holdEntry(virtualPath, userId)
		return await this.status(entry.systemPath, userId, {includeIndexedDirectorySize, heldPath: entry.path})
	}

	async annotateIndexedDirectorySizes(files: readonly File[]) {
		// Listing metadata is allowed to use the index only. An omitted path stays
		// undefined instead of turning a fast listing into a recursive filesystem walk.
		const directoryPaths = files.filter(({type}) => type === 'directory').map(({path}) => path)
		if (directoryPaths.length === 0) return [...files]
		const indexedSizes = await this.fileIndex.directorySizes(directoryPaths).catch(() => [])
		const sizesByPath = new Map(indexedSizes.map(({virtualPath, size}) => [virtualPath, size]))
		return files.map((file) => {
			const size = sizesByPath.get(file.path)
			return size === undefined ? file : {...file, size}
		})
	}

	// Revoke references to a removed path and its descendants. Call before
	// replacing content so the new directory cannot inherit the old access.
	async removeReferencesWithin(virtualPath: string) {
		virtualPath = normalizePath(virtualPath)
		await this.memberShares.removeWithin(virtualPath)
		// App paths have no recursive watcher. Files mutations and app uninstall
		// clean these up directly; daily checks handle changes made elsewhere.
		if (virtualPath.startsWith('/Apps/')) {
			await this.samba.removeSharesWithin(virtualPath)
			await this.favorites.removeWithin(virtualPath)
		}
		await this.#umbreld.mcp.removeFileGrantsWithin(virtualPath)
	}

	async getStorageUsage() {
		// External, Network, and Backups are deliberately absent: these aggregates
		// account only for owner/member Files roots stored on indexed device storage.
		const memberPaths = (await this.#umbreld.user.listMembers()).flatMap(({id}) => [
			`/Users/${id}`,
			`/Users/${id}/Trash`,
		])
		const virtualPaths = ['/Home', '/Trash', ...memberPaths]
		const indexedSizes = await this.fileIndex.directorySizes(virtualPaths).catch(() => [])
		const sizesByPath = new Map(indexedSizes.map(({virtualPath, size}) => [virtualPath, size]))
		const usages = await Promise.all(
			virtualPaths.map((virtualPath) => {
				const indexedSize = sizesByPath.get(virtualPath)
				if (indexedSize !== undefined) return indexedSize
				return pRetry(() => getLiveDirectorySize(this.virtualToSystemPathUnsafe(virtualPath)), {retries: 2}).catch(
					() => 0,
				)
			}),
		)
		const thumbnails = await pRetry(() => getLiveDirectorySize(this.thumbnails.thumbnailDirectory), {
			retries: 2,
		}).catch(() => 0)
		return [...usages, thumbnails].reduce((total, usage) => total + usage, 0)
	}

	// Checks if a filename is hidden
	isHidden(filename: string) {
		return (
			this.hiddenFiles.includes(filename) ||
			this.hiddenExtensions.some((extension) => filename.endsWith(extension)) ||
			/^\.(?:data|[A-Za-z0-9_-]+)-moving-[0-9a-f-]+(?:\.tmp)?$/.test(filename)
		)
	}

	// Lists the contents of the root directory.
	// This is a special case since the root directory doesn't map to a system path.
	async #listRoot() {
		const statuses = await Promise.all(
			[...this.baseDirectories.values()].map((systemPath) =>
				this.status(systemPath, OWNER_USER_ID, {includeIndexedDirectorySize: false}),
			),
		)
		const files = await this.annotateIndexedDirectorySizes(statuses)
		return {
			name: '',
			path: '/',
			type: 'directory',
			size: undefined,
			modified: 0,
			operations: [],
			files,
		}
	}

	// Lists the contents of a directory given a virtual path.
	// Will return all files in the directory up to this.maxDirectoryListing
	// We safely stream the directory to avoid blowing up Node.js if the directory is large.
	async list(virtualPath: string, userId: string = OWNER_USER_ID): Promise<DirectoryListing> {
		virtualPath = normalizePath(virtualPath)

		// Special handling for the root directory since it doesn't map to a system path.
		// Only the owner has a root listing (their base directories); members browse
		// from their own /Users/<slug> home.
		if (virtualPath === '/') {
			if (userId !== OWNER_USER_ID) throw new Error('[forbidden] /')
			return this.#listRoot()
		}

		// Members may traverse the ancestors of paths shared with them, seeing
		// only the whitelisted entries leading down to their shares
		if (userId !== OWNER_USER_ID && this.ownerOfPath(virtualPath) !== userId) {
			const share = await this.memberShares.shareGrantFor(virtualPath, userId)
			if (!share) {
				const visibleChildren = await this.memberShares.visibleChildrenFor(virtualPath, userId)
				if (!visibleChildren) throw new Error(`[forbidden] '${virtualPath}'`)
				return this.#listSharedAncestor(virtualPath, visibleChildren, userId)
			}
		}

		// Get the system path and directory details
		const systemPath = await this.virtualToSystemPath(virtualPath, userId)
		const directoryDetails = await this.statusOf(virtualPath, userId).catch((error) => {
			if (error?.message?.includes('ENOENT')) throw new Error('[does-not-exist]')
			throw error
		})

		// List the contents of the directory
		const fileJobs = []
		let truncatedAt: number | undefined = undefined
		// We open an async iterator to the directory so we can safely stream a large directory
		// and exit if it gets too big.
		// Iterate over the directory contents
		let count = 0
		await using directory = await this.holdDirectory(virtualPath, userId)
		for await (const name of directory.names()) {
			// Skip hidden files
			if (this.isHidden(name)) continue

			// Push the file details job to the queue to limit concurrency
			const fileSystemPath = nodePath.join(systemPath, name)
			fileJobs.push(
				this.status(fileSystemPath, userId, {
					includeIndexedDirectorySize: false,
					heldPath: directory.entry(name),
				}).catch((error) => {
					this.logger.error(`Failed to get status for '${fileSystemPath}'`, error)
					return undefined
				}),
			)
			count++
			// If we've reached the maximum number of files, set the truncatedAt property
			// and break out of the loop.
			if (count >= this.maxDirectoryListing) {
				truncatedAt = this.maxDirectoryListing
				break
			}
		}

		// Filter out any files that failed to get status
		const statuses = (await Promise.all(fileJobs)).filter((file) => file !== undefined) as File[]
		const files = await this.annotateIndexedDirectorySizes(statuses)

		return {
			...directoryDetails,
			files,
			truncatedAt,
		}
	}

	// A filtered listing of a directory a member may only traverse on the way
	// down to paths shared with them: just the whitelisted entries, and no
	// operations on entries that aren't themselves covered by a grant.
	async #listSharedAncestor(virtualPath: string, childNames: string[], userId: string): Promise<DirectoryListing> {
		const systemPath = this.virtualToSystemPathUnsafe(virtualPath)
		const directoryDetails = await this.status(systemPath, userId, {includeIndexedDirectorySize: false}).catch(
			(error) => {
				if (error?.message?.includes('ENOENT')) throw new Error('[does-not-exist]')
				throw error
			},
		)

		const files: File[] = []
		for (const childName of childNames) {
			const file = await this.status(nodePath.join(systemPath, childName), userId, {
				includeIndexedDirectorySize: false,
			}).catch(() => undefined)
			if (file) files.push(file)
		}

		// Intermediate ancestors can contain owner data outside the member's
		// grants, so exposing their aggregate size would disclose that hidden
		// content. Only annotate children whose complete subtree is covered by a
		// share; deeper traversal-only ancestors retain the default zero size.
		const sharedFiles = (
			await Promise.all(
				files.map(async (file) => ((await this.memberShares.shareGrantFor(file.path, userId)) ? file : undefined)),
			)
		).filter((file): file is File => file !== undefined)
		const annotatedSharedFiles = await this.annotateIndexedDirectorySizes(sharedFiles)
		const annotatedByPath = new Map(annotatedSharedFiles.map((file) => [file.path, file]))
		const annotatedFiles = files.map((file) => annotatedByPath.get(file.path) ?? file)

		return {
			...directoryDetails,
			files: annotatedFiles,
			truncatedAt: undefined,
		}
	}

	// Recursively stream the contents of a virtual directory
	async *streamContents(virtualPath: string, userId: string = OWNER_USER_ID) {
		virtualPath = normalizePath(virtualPath)
		const systemPath = await this.virtualToSystemPath(virtualPath, userId)
		const directoryStream = getDirectoryStream(systemPath, {recursive: true})
		for await (const systemPath of directoryStream) yield systemPath
	}

	// Track a copy/move in operationsInProgress so it shows in the floating
	// operations island, run it, then clear it.
	async trackOperation(
		{
			type,
			sourceSystemPath,
			destinationSystemPath,
			destinationVirtualPath,
			appId,
			userId = OWNER_USER_ID,
			heldSourcePath,
		}: {
			type: 'copy' | 'move'
			sourceSystemPath: string
			destinationSystemPath: string
			destinationVirtualPath?: string
			appId?: string
			userId?: string
			// The source named through the directory a request holds open
			heldSourcePath?: string
		},
		run: (
			onProgress: (progress: {progress: number; bytesPerSecond: number; secondsRemaining?: number}) => void,
		) => Promise<void>,
	) {
		const operationProgress: OperationProgress = {
			id: randomUUID(),
			type,
			userId,
			file: await this.status(sourceSystemPath, OWNER_USER_ID, {heldPath: heldSourcePath}),
			destinationPath: destinationVirtualPath ?? this.systemToVirtualPath(destinationSystemPath),
			appId,
			percent: 0,
			bytesPerSecond: 0,
		}
		this.operationsInProgress.push(operationProgress)
		this.#umbreld.eventBus.emit('files:operation-progress', this.operationsInProgress)

		try {
			await run((progress) => {
				operationProgress.percent = progress.progress
				operationProgress.bytesPerSecond = progress.bytesPerSecond
				operationProgress.secondsRemaining = progress.secondsRemaining
				this.#umbreld.eventBus.emit('files:operation-progress', this.operationsInProgress)
			})
		} finally {
			this.operationsInProgress = this.operationsInProgress.filter((operation) => operation !== operationProgress)
			this.#umbreld.eventBus.emit('files:operation-progress', this.operationsInProgress)
		}
	}

	// Copies a source a request holds into a directory it holds, as
	// `destinationSystemPath`. A directory is passed with a trailing slash, as
	// rsync takes one whose contents are to be copied.
	async #copyWithProgress(
		source: HeldEntry,
		sourceSystemPath: string,
		destination: HeldDirectory,
		destinationSystemPath: string,
		{move = false, userId = OWNER_USER_ID}: {move?: boolean; userId?: string} = {},
	) {
		// Error handling consistent with fse.copy and move
		if (await pathEntryExists(destination.entry(nodePath.basename(destinationSystemPath)))) {
			throw new Error('[destination-already-exists]')
		}
		if (destinationSystemPath.startsWith(sourceSystemPath)) throw new Error('[subdir-of-self]')

		// The copy is made by a sandboxed command, which is shown what is held
		// open here and never what is at these paths by the time it starts. It
		// writes to the directory the copy is made in. It reads the source and
		// nothing beside it, where that is a directory or a file. Anything else,
		// a link above all, only shows as what it is from the directory it is
		// in, so it is shown that directory.
		//
		// It sees the two at places of their own, FROM and TO. At their real
		// paths one can be inside the other, as a link is inside the folder it
		// is copied into, and then one of them can't be put where it goes.
		let readablePath = source.directory.at(COPY_FROM)
		let from = `${COPY_FROM}/${source.name}`
		let heldSource: {close(): Promise<void>} | undefined
		if (sourceSystemPath.endsWith('/')) {
			// The directory is held through the one the request holds it in, so
			// what is copied is the entry that a move then removes. Only a copy
			// follows a source that is a link, and looks it up again to do so.
			const isLink = !move && (await fse.lstat(source.path)).isSymbolicLink()
			const directory = (heldSource = isLink
				? await this.holdDirectory(this.systemToVirtualPath(source.systemPath), userId)
				: await source.directory.hold(source.name))
			readablePath = directory.at(COPY_FROM)
			from = `${COPY_FROM}/`
		} else if (source.isRoot) {
			// The top of what a request may reach is copied as the folder it is
			throw new Error('[source-not-exists]')
		} else if ((await fse.lstat(source.path)).isFile()) {
			const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
			const file = (heldSource = await open(source.path, flags))
			readablePath = {path: COPY_FROM, descriptor: file.fd}
			from = COPY_FROM
		}
		try {
			const writablePath = destination.at(COPY_TO)
			const to = `${COPY_TO}/${nodePath.basename(destinationSystemPath)}`
			await this.trackOperation(
				{type: move ? 'move' : 'copy', sourceSystemPath, destinationSystemPath, userId, heldSourcePath: source.path},
				async (onProgress) => {
					// Attempt instant copy via reflink on supported filesystems (e.g. zfs)
					if (await this.#canCopyByReflink(source, destination)) {
						try {
							await sandboxed('cp', ['--archive', '--reflink=always', '--no-target-directory', from, to], {
								network: false,
								gpu: false,
								readablePaths: [readablePath],
								writablePaths: [writablePath],
								user: 'root',
								deviceFiles: true,
							})
							return onProgress({progress: 100, bytesPerSecond: 0})
						} catch {
							// Reflink not supported after all, fall back to rsync
						}
					}
					// Copy with rsync, which tracks progress
					await copyWithProgress(from, to, onProgress, {readablePath, writablePath})
				},
			)
		} finally {
			await heldSource?.close()
		}

		// If we're moving, delete the source file or directory on completion
		if (move) await source.directory.remove(source.name)
	}

	// Whether a copy can be made by sharing the source's blocks, which is
	// instant. The filesystem has to be one that does it, and both ends on it.
	async #canCopyByReflink(source: HeldEntry, destination: HeldDirectory) {
		const [sourceStats, destinationStats, {type}] = await Promise.all([
			fse.lstat(source.path),
			fse.stat(destination.path),
			statfs(destination.path),
		])
		return sourceStats.dev === destinationStats.dev && REFLINK_FILESYSTEMS.has(type)
	}

	// Copies a file or directory from one virtual path to another.
	async copy(
		sourceVirtualPath: string,
		destinationVirtualDirectory: string,
		{
			collision = 'error',
			userId = OWNER_USER_ID,
			rewindRestoreToken,
		}: {collision?: string; userId?: string; rewindRestoreToken?: symbol} = {},
	) {
		sourceVirtualPath = normalizePath(sourceVirtualPath)
		destinationVirtualDirectory = normalizePath(destinationVirtualDirectory)

		// Authorize every caller-supplied path before consulting advisory
		// operations, which include the global Cloud destination policy.
		let sourceSystemPath = await this.virtualToSystemPath(sourceVirtualPath, userId)
		const destinationSystemDirectory = await this.virtualToSystemPath(destinationVirtualDirectory, userId)

		// Check if operation is allowed
		const allowedOperations = await this.getAllowedOperations(destinationVirtualDirectory, userId, {
			rewindRestoreToken,
		})
		if (!allowedOperations.includes('writable')) {
			await this.assertCloudMutablePath(destinationVirtualDirectory, userId)
			throw new Error('[operation-not-allowed]')
		}

		// Error if the source doesn't exist
		await using source = await this.holdEntry(sourceVirtualPath, userId).catch(() => {
			throw new Error('[source-not-exists]')
		})
		const sourceStats = await fse.stat(source.path).catch(() => {
			throw new Error('[source-not-exists]')
		})

		// Error if the destination directory doesn't exist
		await using destination = await this.holdDirectory(destinationVirtualDirectory, userId).catch(() => {
			throw new Error(`[destination-not-exist]`)
		})

		// Check we have enough free space on the destination
		const diskUsage = await getDiskUsageByPath(destinationSystemDirectory)
		const buffer = 1024 * 1024 * 1024 * 1 // 1GB
		const neededSpace = sourceStats.size + buffer
		if (diskUsage.available < neededSpace) throw new Error('[not-enough-space]')

		// Add trailing slash to source path if it's a directoryso we only copy the contents
		if (sourceStats.isDirectory()) sourceSystemPath = `${sourceSystemPath}/`

		// Build absolute destination path
		let destinationSystemPath = nodePath.join(destinationSystemDirectory, nodePath.basename(sourceSystemPath))
		const rewindRestoreTarget = this.systemToVirtualPath(destinationSystemPath)

		// Always use 'keep-both' collision handling for same directory copies
		const isSameDirectory = nodePath.dirname(sourceVirtualPath) === destinationVirtualDirectory
		if (isSameDirectory) collision = 'keep-both'

		// Handle name collisions
		if (collision === 'error') {
			const destinationExists = await pathEntryExists(destination.entry(nodePath.basename(destinationSystemPath)))
			if (destinationExists) throw new Error('[destination-already-exists]')
		} else if (collision === 'keep-both') {
			destinationSystemPath = await this.getUniqueName(destinationSystemPath, {directory: destination})
		}

		// Collision handling can change the target path. Authorize the final path,
		// and require permission to remove it before replacing existing content.
		destinationSystemPath = await this.authorizeDestinationSystemPath(destinationSystemPath, userId, {
			replace: collision === 'replace',
			rewindRestoreToken,
			rewindRestoreTarget,
		})

		if (collision === 'replace') {
			// Remove the destination file/directory so that in the case of a directory, the contents are fully replaced
			// This entire fse.remove and subsequent fse.copy action is not atomic. If the copy fails, the original destination content will not be restored.
			await this.removeReferencesWithin(this.systemToVirtualPath(destinationSystemPath))
			await destination.remove(nodePath.basename(destinationSystemPath))
		}

		// Perform the copy operation
		await this.#copyWithProgress(source, sourceSystemPath, destination, destinationSystemPath, {userId})
		// A replacement may leave stale descendants from the old destination.
		// Clear them only after the filesystem copy so index scheduling cannot
		// delay the actual operation.
		if (collision === 'replace') {
			this.#updateFileIndex(`clear replaced destination '${destinationSystemPath}'`, () =>
				this.fileIndex.removePath(destinationSystemPath),
			)
		}
		this.#updateFileIndex(`copy to '${destinationSystemPath}'`, () =>
			this.fileIndex.reconcilePath(destinationSystemPath),
		)

		// Return the virtual path of the new copy
		return this.systemToVirtualPath(destinationSystemPath)
	}

	async restoreFromRewind(
		workItems: RewindRestoreWorkItem[],
		confirmedSyncIds: string[],
		userId: string = OWNER_USER_ID,
	) {
		if (workItems.length === 0) throw new Error('[operation-not-allowed]')
		const normalizedItems = workItems.map((item) => {
			const sourcePath = normalizePath(item.path)
			const components = sourcePath.split('/').filter(Boolean)
			if (components[0] !== 'Backups' || !['Home', 'Apps'].includes(components[2])) {
				throw new Error('[operation-not-allowed]')
			}
			return {
				...item,
				path: sourcePath,
				toDirectory: normalizePath(item.toDirectory),
			}
		})
		const targetPaths = normalizedItems.map(({path, toDirectory}) =>
			normalizePath(`${toDirectory}/${nodePath.basename(path)}`),
		)

		await this.cloud.restoreForRewind({
			userId,
			confirmedSyncIds,
			targetPaths,
			restore: async (rewindRestoreToken) => {
				for (const item of normalizedItems) {
					await this.copy(item.path, item.toDirectory, {
						collision: item.collision,
						userId,
						rewindRestoreToken,
					})
				}
			},
		})
		return true
	}

	// Moves a file or directory from one virtual path to another.
	async move(
		sourceVirtualPath: string,
		destinationVirtualDirectory: string,
		{collision = 'error', userId = OWNER_USER_ID}: {collision?: string; userId?: string} = {},
	) {
		sourceVirtualPath = normalizePath(sourceVirtualPath)
		destinationVirtualDirectory = normalizePath(destinationVirtualDirectory)

		// Authorize every caller-supplied path before consulting advisory
		// operations, which include the global Cloud destination policy.
		let sourceSystemPath: string
		try {
			sourceSystemPath = await this.virtualToSystemPath(sourceVirtualPath, userId)
		} catch (error) {
			// Preserve the public behavior for traversal outside a Files base:
			// source paths are protected operations, not addressable locations.
			if ((error as Error).message.startsWith('[invalid-base]')) throw new Error('[operation-not-allowed]')
			throw error
		}
		const destinationSystemDirectory = await this.virtualToSystemPath(destinationVirtualDirectory, userId)

		// If the destination is the current containing folder then the file is already in the correct location
		// so we don't need to do anything.
		if (nodePath.dirname(sourceVirtualPath) === destinationVirtualDirectory) return sourceVirtualPath

		// Check if operation is allowed on source
		const allowedSourceOperations = await this.getAllowedOperations(sourceVirtualPath, userId)
		if (!allowedSourceOperations.includes('move')) {
			await this.assertCloudMutablePath(sourceVirtualPath, userId)
			throw new Error('[operation-not-allowed]')
		}

		// Check if operation is allowed on destination
		const allowedDestinationOperations = await this.getAllowedOperations(destinationVirtualDirectory, userId)
		if (!allowedDestinationOperations.includes('writable')) {
			await this.assertCloudMutablePath(destinationVirtualDirectory, userId)
			throw new Error('[operation-not-allowed]')
		}

		// Error if the source doesn't exist
		await using source = await this.holdEntry(sourceVirtualPath, userId).catch(() => {
			throw new Error('[source-not-exists]')
		})
		const sourceStats = await fse.stat(source.path).catch(() => {
			throw new Error('[source-not-exists]')
		})

		// Error if the destination directory doesn't exist
		await using destination = await this.holdDirectory(destinationVirtualDirectory, userId).catch(() => {
			throw new Error('[destination-not-exist]')
		})
		const targetDirectoryStats = await fse.stat(destination.path)

		// Add trailing slash to source path if it's a directoryso we only copy the contents
		if ((await fse.lstat(source.path)).isDirectory()) sourceSystemPath = `${sourceSystemPath}/`

		// Build absolute destination path
		let destinationSystemPath = nodePath.join(destinationSystemDirectory, nodePath.basename(sourceSystemPath))

		// Handle name collisions
		if (collision === 'keep-both') {
			destinationSystemPath = await this.getUniqueName(destinationSystemPath, {directory: destination})
		}

		// Collision handling can change the target path. Authorize the final path,
		// and require permission to remove it before replacing existing content.
		destinationSystemPath = await this.authorizeDestinationSystemPath(destinationSystemPath, userId, {
			replace: collision === 'replace',
		})

		const destinationName = nodePath.basename(destinationSystemPath)
		if (collision === 'replace') {
			await this.removeReferencesWithin(this.systemToVirtualPath(destinationSystemPath))
			await destination.remove(destinationName)
		}

		// Toggle move operation based on for cross fs moves.
		// Also allow overriding this so we can test both variants in the test suite.
		const forceSlowMoveWithProgress = process.env.UMBRELD_FORCE_SLOW_MOVE_WITH_PROGRESS === 'true'
		const isMovingAcrossFilesystems = sourceStats.dev !== targetDirectoryStats.dev
		if (isMovingAcrossFilesystems || forceSlowMoveWithProgress) {
			// If we're moving across filesystems there will be a slow copy and delete so
			// we'll use our own implementation that reports progress.
			await this.#copyWithProgress(source, sourceSystemPath, destination, destinationSystemPath, {move: true, userId})
		} else {
			// Otherwise we can use native system move for instant atomic move on the same filesystem.
			// Named through the directories held, the two no longer show as one
			// inside the other, so that is checked on their paths.
			if (sourceSystemPath.endsWith('/') && destinationSystemPath.startsWith(sourceSystemPath)) {
				throw new Error('[subdir-of-self]')
			}
			await move(source.path, destination.entry(destinationName))
		}
		await this.removeReferencesWithin(sourceVirtualPath)
		if (collision === 'replace') {
			this.#updateFileIndex(`clear replaced destination '${destinationSystemPath}'`, () =>
				this.fileIndex.removePath(destinationSystemPath),
			)
		}
		this.#updateFileIndex(`move '${sourceSystemPath}' to '${destinationSystemPath}'`, () =>
			this.fileIndex.movePath(sourceSystemPath, destinationSystemPath),
		)

		// Return the virtual path of the new location
		return this.systemToVirtualPath(destinationSystemPath)
	}

	// Rename a file or directory
	async rename(sourceVirtualPath: string, newName: string, userId: string = OWNER_USER_ID): Promise<string> {
		sourceVirtualPath = normalizePath(sourceVirtualPath)

		// Authorize before consulting Cloud-aware advisory operations.
		const sourceSystemPath = await this.virtualToSystemPath(sourceVirtualPath, userId)

		// Check if operation is allowed.
		const allowedOperations = await this.getAllowedOperations(sourceVirtualPath, userId)
		if (!allowedOperations.includes('rename')) {
			await this.assertCloudMutablePath(sourceVirtualPath, userId)
			throw new Error(`[operation-not-allowed]`)
		}

		// Ensure that a new name is valid.
		if (!isValidFilename(newName)) throw new Error(`[invalid-filename] Invalid filename: '${newName}'`)

		// If the new name is identical to the current base name, do nothing.
		const currentName = nodePath.basename(sourceSystemPath)
		if (currentName === newName) return sourceVirtualPath

		// Determine the parent directory (system path) and compute the new candidate system path.
		const parentDirectory = nodePath.dirname(sourceSystemPath)
		const targetSystemPath = await this.authorizeDestinationSystemPath(nodePath.join(parentDirectory, newName), userId)

		// Perform the renaming operation by moving the file/directory.
		await using source = await this.holdEntry(sourceVirtualPath, userId).catch(() => {
			throw new Error('[source-not-exists]')
		})
		await move(source.path, source.directory.entry(newName))
		await this.removeReferencesWithin(sourceVirtualPath)
		this.#updateFileIndex(`rename '${sourceSystemPath}' to '${targetSystemPath}'`, () =>
			this.fileIndex.movePath(sourceSystemPath, targetSystemPath),
		)

		// Convert the target system path back into a virtual path and return it.
		return this.systemToVirtualPath(targetSystemPath)
	}

	// Trash a file or directory
	async trash(virtualPath: string, userId: string = OWNER_USER_ID, expectedRevision?: PublishedFileRevision) {
		const operation = () => this.#trash(virtualPath, userId, expectedRevision)
		if (!expectedRevision) return operation()
		return (await this.#trashClaimQueue.add(operation))!
	}

	async #trash(virtualPath: string, userId: string, expectedRevision?: PublishedFileRevision) {
		virtualPath = normalizePath(virtualPath)

		// Authorize before consulting Cloud-aware advisory operations.
		const systemPath = await this.virtualToSystemPath(virtualPath, userId)

		// Check if operation is allowed
		const allowedOperations = await this.getAllowedOperations(virtualPath, userId)
		if (!allowedOperations.includes('trash')) {
			await this.assertCloudMutablePath(virtualPath, userId)
			throw new Error('[operation-not-allowed]')
		}

		// Calculate the target trash system path (the user's own trash)
		const trashSystemRoot = await this.virtualToSystemPath(this.trashRootForUser(userId), userId)
		const trashSystemPath = await nodePath.join(trashSystemRoot, nodePath.basename(systemPath))
		let claimedSystemPath = systemPath
		let revisionClaim: PublishedRevisionClaim | undefined

		// The entry leaves the directory it is in for the trash, both held open
		await using source = await this.holdEntry(virtualPath, userId).catch(() => {
			throw new Error('[source-not-exists]')
		})
		await using trash = await this.holdDirectoryMaking(trashSystemRoot, userId)

		if (expectedRevision) {
			revisionClaim = await this.#claimPublishedRevision(source.directory, systemPath, userId, expectedRevision)
			claimedSystemPath = revisionClaim.claimSystemPath
		}

		// Retry on error to work around collision race condition
		// TODO: Add better handling in getUniqueName() for this.
		let uniqueTrashSystemPath = ''
		try {
			await pRetry(
				async () => {
					// Get a unique trash system path
					uniqueTrashSystemPath = await this.getUniqueName(trashSystemPath, {maxIndex: 1000, directory: trash})

					// Move the atomically-claimed revision, or the ordinary pathname for
					// Files calls that do not carry an expected revision.
					await move(source.directory.entryAt(claimedSystemPath), trash.entryAt(uniqueTrashSystemPath))
				},
				{
					retries: 10,
					minTimeout: 100,
					maxTimeout: 100,
					shouldRetry: (error) => error.message === '[destination-already-exists]',
				},
			)
		} catch (error) {
			if (revisionClaim && (await fse.pathExists(source.directory.entryAt(revisionClaim.claimSystemPath)))) {
				await this.#restoreQuarantinedTrashSource(source.directory, revisionClaim.claimSystemPath, systemPath)
			}
			if (revisionClaim) await this.#removeTrashClaimManifest(source.directory, revisionClaim.manifestSystemPath)
			throw error
		}
		if (revisionClaim) await trash.sync()
		if (revisionClaim) await this.#removeTrashClaimManifest(source.directory, revisionClaim.manifestSystemPath)
		// Write the meta data for the trashed file or directory
		// TODO: Migrate this to SQLite
		const trashMetaDirectory = this.trashMetaDirectoryForUser(userId)
		await fse.ensureDir(trashMetaDirectory).catch(() => {})
		const trashMetaSystemPath = nodePath.join(trashMetaDirectory, `${nodePath.basename(uniqueTrashSystemPath)}.json`)
		await fse.writeFile(trashMetaSystemPath, JSON.stringify({path: virtualPath} satisfies Trashmeta))

		await this.removeReferencesWithin(virtualPath)
		const indexUpdate = this.#updateFileIndex(`trash '${systemPath}' as '${uniqueTrashSystemPath}'`, () =>
			this.fileIndex.movePath(systemPath, uniqueTrashSystemPath),
		)
		if (expectedRevision) await indexUpdate

		// Return the virtual path of the trashed file or directory
		return this.systemToVirtualPath(uniqueTrashSystemPath)
	}

	// Recover a revision claim left by a stopped revision-checked trash move. The
	// journal is scoped to the authorized source directory and restoration uses
	// link() so it can never replace a newer pathname.
	async recoverTrashClaim(virtualPath: string, userId: string = OWNER_USER_ID) {
		return (
			(await this.#trashClaimQueue.add(async () => {
				virtualPath = normalizePath(virtualPath)
				const systemPath = await this.virtualToSystemPath(virtualPath, userId)
				await using entry = await this.holdEntry(virtualPath, userId).catch(unlessMissing)
				if (!entry) return false
				const recovered = await this.#recoverTrashClaim(entry.directory, systemPath, userId)
				if (!recovered) return false
				await this.#finishTrashClaimRecovery(entry.directory, recovered)
				return true
			})) ?? false
		)
	}

	// Recover every interrupted revision claim in a boot-time background sweep. Claims can
	// be left in Home by a Photos delete or in Trash by a Photos permanent delete;
	// scanning both account-owned roots makes the journal useful after a reboot,
	// not only when an operation happens to retry the same visible pathname.
	async recoverTrashClaims() {
		const memberRoots = (await this.#umbreld.user.listMembers()).flatMap(({id}) => this.#memberIndexRoots(id))
		const roots = [...this.#staticIndexRoots(), ...memberRoots].filter(
			(root) => root.kind === 'home' || root.kind === 'trash',
		)
		for (const root of roots) {
			await using held = await holdDirectory(root.systemPath).catch(() => undefined)
			if (!held) continue
			for await (const manifestSystemPath of walkTrashClaimManifests(root.systemPath)) {
				await this.#trashClaimQueue.add(async () => {
					// A claim is recovered through the directory it is in, held open,
					// which is reached from the root that was walked to find it
					await using directory = await held
						.descend(nodePath.relative(root.systemPath, nodePath.dirname(manifestSystemPath)), {followLinks: false})
						.catch(() => undefined)
					if (!directory) return
					const manifest = await this.#readTrashClaimManifest(directory, manifestSystemPath)
					if (!manifest) {
						if (await fse.pathExists(directory.entryAt(manifestSystemPath))) {
							this.logger.error(`Ignoring invalid trash claim manifest '${manifestSystemPath}'`)
						}
						return
					}
					if (
						!isPathInsideOrEqual(root.systemPath, manifest.originalSystemPath) ||
						trashClaimPaths(manifest.originalSystemPath).manifestSystemPath !== manifestSystemPath
					) {
						this.logger.error(`Ignoring invalid trash claim manifest '${manifestSystemPath}'`)
						return
					}
					const recovered = await this.#recoverTrashClaim(directory, manifest.originalSystemPath, root.ownerId)
					if (recovered) await this.#finishTrashClaimRecovery(directory, recovered)
				})
			}
		}
	}

	// A claim is made, recovered and released through the directory the entry
	// is in, which the caller holds open: the hidden claim and its manifest
	// are its neighbours there.
	async #claimPublishedRevision(
		directory: HeldDirectory,
		systemPath: string,
		userId: string,
		expectedRevision: PublishedFileRevision,
	): Promise<PublishedRevisionClaim> {
		// A stopped earlier attempt may have left its atomically-claimed entry
		// hidden beside this path. Recover it before starting another claim; the
		// caller retries after the index observes the restored pathname.
		const recoveredClaim = await this.#recoverTrashClaim(directory, systemPath, userId)
		if (recoveredClaim) {
			await this.#finishTrashClaimRecovery(directory, recoveredClaim)
			throw new Error('[trash-claim-recovered]')
		}

		// Atomically take this directory entry out of the visible namespace, then
		// inspect the object we actually claimed. A check followed by a separate
		// move or unlink could act on a replacement installed between those calls.
		const claim = trashClaimPaths(systemPath)
		await this.#writeTrashClaimManifest(directory, claim.manifestSystemPath, {
			version: 1,
			originalSystemPath: systemPath,
			revision: expectedRevision,
		})
		await rename(directory.entryAt(systemPath), directory.entryAt(claim.claimSystemPath)).catch(async (error) => {
			await this.#removeTrashClaimManifest(directory, claim.manifestSystemPath).catch((cleanupError) =>
				this.logger.error(`Failed to remove unused trash claim '${claim.manifestSystemPath}'`, cleanupError),
			)
			if ((error as NodeJS.ErrnoException).code === 'ENOENT') throw new Error('[source-not-exists]')
			throw error
		})
		await directory.sync().catch(async (error) => {
			await this.#restoreQuarantinedTrashSource(directory, claim.claimSystemPath, systemPath)
			await this.#removeTrashClaimManifest(directory, claim.manifestSystemPath)
			throw error
		})
		const stats = await lstat(directory.entryAt(claim.claimSystemPath), {bigint: true}).catch(() => undefined)
		if (!matchesPublishedRevision(stats, expectedRevision)) {
			await this.#restoreQuarantinedTrashSource(directory, claim.claimSystemPath, systemPath)
			await this.#removeTrashClaimManifest(directory, claim.manifestSystemPath)
			throw new Error('[source-changed]')
		}
		return claim
	}

	async #recoverTrashClaim(
		directory: HeldDirectory,
		systemPath: string,
		userId: string,
	): Promise<RecoveredTrashClaim | undefined> {
		const {claimSystemPath, manifestSystemPath} = trashClaimPaths(systemPath)
		const [original, claim] = [directory.entryAt(systemPath), directory.entryAt(claimSystemPath)]
		const manifest = await this.#readTrashClaimManifest(directory, manifestSystemPath)
		if (!manifest || manifest.originalSystemPath !== systemPath) {
			if (!(await fse.pathExists(directory.entryAt(manifestSystemPath)))) return
			if (await fse.pathExists(claim)) throw new Error('[invalid-trash-claim]')
			await this.#removeTrashClaimManifest(directory, manifestSystemPath)
			return
		}
		if (!(await fse.pathExists(claim))) {
			// Recovery may have durably restored the original pathname before the
			// worker/index update completed. Keep the journal until that update is
			// repeated so a retry cannot discard Photos state for a visible file.
			const originalStats = await lstat(original, {bigint: true}).catch(() => undefined)
			if (matchesPublishedRevision(originalStats, manifest.revision)) {
				return {sourceSystemPath: claimSystemPath, destinationSystemPath: systemPath, manifestSystemPath}
			}
			// The claimed revision was already moved away and a different file now
			// owns its former name. Never reconcile or trash that replacement.
			await this.#removeTrashClaimManifest(directory, manifestSystemPath)
			return
		}
		let destinationSystemPath = systemPath
		const [claimStats, originalStats] = await Promise.all([
			lstat(claim, {bigint: true}),
			lstat(original, {bigint: true}).catch(() => undefined),
		])
		if (originalStats && claimStats.dev === originalStats.dev && claimStats.ino === originalStats.ino) {
			// A stopped recovery may have created the original hard link but not yet
			// removed the hidden claim. Complete that same recovery idempotently.
			await unlink(claim)
			await directory.sync()
		} else if (originalStats) {
			// A newer file now owns the original pathname. Keep both revisions by
			// exposing the interrupted claim in Trash instead of overwriting either.
			const originalVirtualPath = this.systemToVirtualPath(systemPath)
			const trashRoot = this.trashRootForUser(userId)
			const trashSystemRoot = this.virtualToSystemPathUnsafe(trashRoot)
			await using trash = await this.holdDirectory(trashRoot, userId)
			const recoveredTrashPath = await this.getUniqueName(
				nodePath.join(trashSystemRoot, nodePath.basename(systemPath)),
				{maxIndex: 1000, directory: trash},
			)
			await move(claim, trash.entryAt(recoveredTrashPath))
			destinationSystemPath = recoveredTrashPath
			await trash.sync()
			const trashMetaDirectory = this.trashMetaDirectoryForUser(userId)
			await fse.ensureDir(trashMetaDirectory)
			await fse.writeFile(
				nodePath.join(trashMetaDirectory, `${nodePath.basename(recoveredTrashPath)}.json`),
				JSON.stringify({path: originalVirtualPath} satisfies Trashmeta),
			)
		} else {
			await link(claim, original)
			await unlink(claim)
			await directory.sync()
		}
		return {sourceSystemPath: claimSystemPath, destinationSystemPath, manifestSystemPath}
	}

	async #finishTrashClaimRecovery(directory: HeldDirectory, recovered: RecoveredTrashClaim) {
		await this.fileIndex.movePathRequired(recovered.sourceSystemPath, recovered.destinationSystemPath)
		await this.#removeTrashClaimManifest(directory, recovered.manifestSystemPath)
	}

	async #writeTrashClaimManifest(directory: HeldDirectory, systemPath: string, manifest: TrashClaimManifest) {
		const temporaryName = nodePath.basename(trashClaimManifestTemporaryPath(systemPath))
		const temporary = directory.entry(temporaryName)
		await directory.remove(temporaryName)
		const flags = constants.O_CREAT | constants.O_EXCL | constants.O_WRONLY | constants.O_NOFOLLOW
		const handle = await open(temporary, flags, 0o600)
		try {
			await handle.writeFile(JSON.stringify(manifest))
			await handle.sync()
		} catch (error) {
			await directory.remove(temporaryName).catch(() => {})
			throw error
		} finally {
			await handle.close()
		}
		try {
			await link(temporary, directory.entryAt(systemPath))
			await unlink(temporary)
			await directory.sync()
		} catch (error) {
			await directory.remove(temporaryName).catch(() => {})
			throw error
		}
	}

	async #readTrashClaimManifest(directory: HeldDirectory, systemPath: string): Promise<TrashClaimManifest | undefined> {
		try {
			// Read from the file that was checked, never one put at its name since
			const flags = constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK
			await using handle = await open(directory.entryAt(systemPath), flags)
			const stats = await handle.stat()
			if (!stats.isFile() || stats.size > MAX_TRASH_CLAIM_MANIFEST_BYTES) return
			const value = JSON.parse(await handle.readFile('utf8')) as unknown
			if (!isTrashClaimManifest(value)) return
			return value
		} catch (error) {
			// A link in its place is no manifest, as before it was opened this way
			const code = (error as NodeJS.ErrnoException).code
			if (code === 'ENOENT' || code === 'ELOOP') return
			this.logger.error(`Failed to read trash claim manifest '${systemPath}'`, error)
			return
		}
	}

	async #removeTrashClaimManifest(directory: HeldDirectory, systemPath: string) {
		// One after the other: whoever called closes the directory once this fails
		await directory.remove(nodePath.basename(systemPath))
		await directory.remove(nodePath.basename(trashClaimManifestTemporaryPath(systemPath)))
		await directory.sync()
	}

	async #restoreQuarantinedTrashSource(directory: HeldDirectory, quarantineSystemPath: string, systemPath: string) {
		try {
			// Both names are in the same directory. link() claims the original name
			// without replacing anything a concurrent writer may have put there;
			// unlinking the quarantine then completes an identity-preserving restore.
			await link(directory.entryAt(quarantineSystemPath), directory.entryAt(systemPath))
			await unlink(directory.entryAt(quarantineSystemPath))
		} catch (error) {
			this.logger.error(`Failed to restore a revision-mismatched trash source '${quarantineSystemPath}'`, error)
			throw new Error('[trash-restore-failed]')
		}
	}

	// Restore a file or directory from the trash
	async restore(
		trashVirtualPath: string,
		{
			collision = 'error',
			userId = OWNER_USER_ID,
			waitForIndex = false,
		}: {collision?: string; userId?: string; waitForIndex?: boolean} = {},
	) {
		trashVirtualPath = normalizePath(trashVirtualPath)

		// Authorize before consulting Cloud-aware advisory operations.
		const trashSystemPath = await this.virtualToSystemPath(trashVirtualPath, userId)

		// Check if operation is allowed
		const allowedOperations = await this.getAllowedOperations(trashVirtualPath, userId)
		if (!allowedOperations.includes('restore')) throw new Error('[operation-not-allowed]')

		await using source = await this.holdEntry(trashVirtualPath, userId).catch(() => {
			throw new Error('[source-not-exists]')
		})
		if (!(await pathEntryExists(source.path))) throw new Error('[source-not-exists]')

		// Read the meta data for the trashed file or directory. The trashed item's
		// name is the segment right after the user's trash root (which is 1 segment
		// deep for the owner, 3 for a member: /Users/<slug>/Trash).
		const trashRootDepth = this.trashRootForUser(userId).split('/').filter(Boolean).length
		const pathSegments = trashVirtualPath.split('/').filter(Boolean)
		const itemName = pathSegments[trashRootDepth]
		const isChild = pathSegments.length > trashRootDepth + 1
		const trashMetaSystemPath = nodePath.join(this.trashMetaDirectoryForUser(userId), `${itemName}.json`)
		let targetSystemPath: string
		try {
			const trashMeta = (await fse.readJson(trashMetaSystemPath)) as Trashmeta
			targetSystemPath = await this.virtualToSystemPath(trashMeta.path, userId)
			// Calculate full path if we're recovering a child file or directory
			if (isChild) targetSystemPath = nodePath.join(targetSystemPath, pathSegments.slice(trashRootDepth + 1).join('/'))
		} catch (error) {
			if ((error as Error)?.message?.includes('ENOENT')) throw new Error('[trash-meta-not-exists]')
			throw error
		}

		// Handle name conflicts
		if (collision === 'keep-both') targetSystemPath = await this.getUniqueName(targetSystemPath)
		targetSystemPath = await this.authorizeDestinationSystemPath(targetSystemPath, userId, {
			replace: collision === 'replace',
		})

		// Move the file or directory to the new location, through the directory
		// it goes back to, held open. What is gone of that one is made again.
		await using target = await this.holdDirectoryMaking(nodePath.dirname(targetSystemPath), userId)
		if (collision === 'replace') {
			// Nothing is removed unless there is something to put in its place,
			// and a folder is only ever replaced by a folder
			const restored = await fse.lstat(source.path).catch(() => {
				throw new Error('[source-not-exists]')
			})
			const replaced = await fse.lstat(target.entryAt(targetSystemPath)).catch(() => undefined)
			if (replaced && replaced.isDirectory() !== restored.isDirectory()) {
				throw new Error(
					`[move-failed] Cannot replace a ${replaced.isDirectory() ? 'folder' : 'file'} with a ${restored.isDirectory() ? 'folder' : 'file'}`,
				)
			}
			await this.removeReferencesWithin(this.systemToVirtualPath(targetSystemPath))
			await target.remove(nodePath.basename(targetSystemPath))
		}
		await move(source.path, target.entryAt(targetSystemPath))

		// Delete the meta data if we're recovering a root file or directory.
		// This is part of the real trash operation, so finish it before waiting
		// for the derived index to catch up.
		if (!isChild) await fse.remove(trashMetaSystemPath)

		// An overwrite may replace a directory subtree. Clear its old derived
		// rows after the filesystem move, then index the authoritative result.
		if (collision === 'replace') {
			this.#updateFileIndex(`clear replaced destination '${targetSystemPath}'`, () =>
				this.fileIndex.removePath(targetSystemPath),
			)
		}
		const indexUpdate = this.#updateFileIndex(`restore '${trashSystemPath}' to '${targetSystemPath}'`, () =>
			this.fileIndex.movePath(trashSystemPath, targetSystemPath),
		)
		if (waitForIndex) await indexUpdate

		// Return the virtual path of the restored file or directory
		return this.systemToVirtualPath(targetSystemPath)
	}

	// Empty the trash
	async emptyTrash(userId: string = OWNER_USER_ID) {
		let success = true
		const trashRoot = this.trashRootForUser(userId)
		await this.assertCloudMutablePath(trashRoot, userId)

		// Get the system path for the trash directory (the user's own trash)
		const trashDirectory = await this.virtualToSystemPath(trashRoot, userId)

		// Stream the trash directory contents
		await using trash = await this.holdDirectory(trashRoot, userId)
		await trash.empty().catch((error) => {
			this.logger.error(`Failed to empty the trash`, error)
			success = false
		})
		const trashMetaDirectory = this.trashMetaDirectoryForUser(userId)
		if (await fse.pathExists(trashMetaDirectory)) {
			for await (const systemPath of getDirectoryStream(trashMetaDirectory)) {
				await fse.remove(systemPath).catch((error) => {
					this.logger.error(`Failed to remove '${nodePath.basename(systemPath)}' from trash meta`, error)
					success = false
				})
			}
		}
		this.#updateFileIndex(`reconcile emptied trash '${trashDirectory}'`, () =>
			this.fileIndex.reconcilePath(trashDirectory),
		)

		return success
	}

	// Permanently delete a file or directory
	async delete(virtualPath: string, userId: string = OWNER_USER_ID) {
		return (await this.deleteMany([virtualPath], userId))[0]
	}

	// Permanently delete a batch, resolving any member-owned Cloud roots once
	// before processing individual filesystem entries.
	async deleteMany(
		virtualPaths: string[],
		userId: string = OWNER_USER_ID,
		{
			waitForIndex = false,
			expectedRevisions,
		}: {waitForIndex?: boolean; expectedRevisions?: Map<string, PublishedFileRevision>} = {},
	) {
		const paths = virtualPaths.map(normalizePath)
		const revisions = expectedRevisions
			? new Map([...expectedRevisions].map(([path, revision]) => [normalizePath(path), revision]))
			: undefined
		// Shared-destination resolution consults the global Cloud index, so all
		// request paths must pass authorization before it runs.
		await Promise.all(paths.map((path) => this.virtualToSystemPath(path, userId)))
		const cloudCandidates = await this.cloud.resolveSharedDestinationDeletesAsOwner(userId, paths)
		const deletions = new Map<string, Promise<boolean>>()
		for (const path of paths) {
			if (!deletions.has(path)) {
				const expectedRevision = revisions?.get(path)
				const operation = () => this.deleteOne(path, userId, cloudCandidates.get(path), waitForIndex, expectedRevision)
				deletions.set(
					path,
					expectedRevision ? this.#trashClaimQueue.add(operation).then((result) => result!) : operation(),
				)
			}
		}
		return Promise.all(paths.map((path) => deletions.get(path)!))
	}

	private async deleteOne(
		virtualPath: string,
		userId: string,
		cloudCandidate: SharedDestinationDeleteCandidate | undefined,
		waitForIndex: boolean,
		expectedRevision?: PublishedFileRevision,
	) {
		// Check if operation is allowed
		const allowedOperations = await this.getAllowedOperations(virtualPath, userId)
		if (!allowedOperations.includes('delete')) {
			await this.assertCloudMutablePath(virtualPath, userId)
			throw new Error('[operation-not-allowed]')
		}

		// Get the system path
		const systemPath = await this.virtualToSystemPath(virtualPath, userId)

		// If deleting from /External, remove any shares for this path or its children
		// (External paths aren't covered by the file watcher, so we handle it here)
		if (virtualPath.startsWith('/External/')) {
			await this.samba.removeSharesWithin(virtualPath)
		}

		// Delete the file or directory. Photos supplies the indexed revision for
		// permanent deletion, so atomically claim and validate that exact file before
		// unlinking it. A reboot before the unlink restores the visible Trash entry.
		//
		// It is deleted through the directory it is in, held open. Where that
		// directory is gone, so is the entry.
		let revisionClaim: PublishedRevisionClaim | undefined
		let deletionSystemPath = systemPath
		await using entry = await this.holdEntry(virtualPath, userId).catch(unlessMissing)
		const directory = entry?.directory
		try {
			if (expectedRevision) {
				if (!directory) throw new Error('[source-not-exists]')
				revisionClaim = await this.#claimPublishedRevision(directory, systemPath, userId, expectedRevision)
				deletionSystemPath = revisionClaim.claimSystemPath
			}
			const remove = async () => await directory?.remove(nodePath.basename(deletionSystemPath))
			if (cloudCandidate) {
				await this.cloud.deleteSharedDestinationAsOwner(userId, cloudCandidate, remove)
			} else {
				await remove()
			}
			if (revisionClaim && directory) {
				await directory.sync()
				await this.#removeTrashClaimManifest(directory, revisionClaim.manifestSystemPath)
			}
			await this.removeReferencesWithin(virtualPath)
			const indexUpdate = this.#updateFileIndex(`delete '${systemPath}'`, () => this.fileIndex.removePath(systemPath))
			if (waitForIndex) await indexUpdate
			return true
		} catch (error) {
			if (revisionClaim && directory && (await fse.pathExists(directory.entryAt(revisionClaim.claimSystemPath)))) {
				try {
					await this.#restoreQuarantinedTrashSource(directory, revisionClaim.claimSystemPath, systemPath)
					await this.#removeTrashClaimManifest(directory, revisionClaim.manifestSystemPath)
				} catch (restoreError) {
					// Keep the journal if a replacement owns the original pathname (or
					// restoration otherwise fails) so startup recovery can preserve both.
					this.logger.error(`Failed to restore revision claim for '${systemPath}'`, restoreError)
				}
			}
			this.logger.error(`Failed to delete '${systemPath}'`, error)
			return false
		}
	}

	#updateFileIndex(description: string, update: () => Promise<void>): Promise<void> {
		try {
			return update().catch((error) => this.logger.error(`Failed to update file index after ${description}`, error))
		} catch (error) {
			this.logger.error(`Failed to update file index after ${description}`, error)
			return Promise.resolve()
		}
	}

	// Get allowed operations for a given path. Advisory (the actual operations
	// authorize via virtualToSystemPath), pass the requesting user so member
	// share grants are reflected in the advertised operations.
	async getAllowedOperations(
		virtualPath: string,
		userId: string = OWNER_USER_ID,
		{rewindRestoreToken, rewindRestoreTarget}: {rewindRestoreToken?: symbol; rewindRestoreTarget?: string} = {},
	): Promise<FileOperation[]> {
		virtualPath = normalizePath(virtualPath)

		// Get file status. Uses the unsafe resolver since this is advisory and the
		// caller authorizes the actual operation via virtualToSystemPath.
		let isFile = false
		let isDirectory = false
		try {
			const file = await fse.lstat(this.virtualToSystemPathUnsafe(virtualPath))
			isFile = file.isFile()
			isDirectory = file.isDirectory()
		} catch {}

		// Start with all operations
		const operations = new Set(ALL_OPERATIONS)

		// Remove non-default operations
		operations.delete('restore')
		operations.delete('delete')
		operations.delete('favorite')
		operations.delete('unarchive')
		operations.delete('share')

		// Add file specific operations
		if (isFile) {
			if (this.archive.isUnarchiveable(virtualPath)) operations.add('unarchive')
		}

		// Add directory specific operations
		if (isDirectory) {
			operations.add('favorite')
			operations.add('share')
		}

		// Apply the operation rules against the owner-namespace form of the path so
		// members get the same protections (a member's /Users/<slug>/Trash behaves
		// like the owner's /Trash, their home like /Home).
		const rulePath = this.#operationRulePath(virtualPath)

		// Disable creating files in readonly directories
		const isReadonly =
			rulePath === '/External' ||
			match(rulePath, ['/Network', '/Network/*']) ||
			rulePath === '/Backups' ||
			rulePath.startsWith('/Backups/')
		if (isReadonly) operations.delete('writable')

		// Remove destructive operations if the path is protected
		// Note only the exact paths are protected, not necessarily the children.
		// e.g /Home/Downloads is protected but /Home/Downloads/file.txt is not.
		// Children could be protected with /Home/Downloads/**
		let isProtected = match(rulePath, [
			'/*',
			'/Home/Downloads',
			'/External/*',
			'/Network/*',
			'/Network/*/*',
			'/Backups',
			'/Backups/**',
		])

		// For /Apps/* paths, only protect if the app id is installed
		if (match(rulePath, ['/Apps/*'])) {
			const appId = nodePath.basename(rulePath)
			isProtected = await this.#umbreld.apps.isInstalled(appId)
		}

		// Every descendant of an installed machine directory is canonical runtime
		// state. Expose it read-only for inspection/copying; lifecycle changes must
		// go through Machines so disks, firmware and definitions cannot be moved or
		// replaced underneath a running guest. Orphaned directories remain mutable.
		const machinePath = /^\/Machines\/([^/]+)(?:\/.*)?$/.exec(rulePath)
		if (machinePath && (await this.#umbreld.machines.exists(machinePath[1]))) {
			isProtected = true
			operations.delete('writable')
		}

		const dataRootRelation = this.#umbreld.apps.getDataRootPathRelation(rulePath)
		if (
			dataRootRelation === 'active-root' ||
			dataRootRelation === 'contains-root' ||
			dataRootRelation === 'contains-active-root' ||
			dataRootRelation === 'inside-active-root'
		) {
			isProtected = true
		}
		if (dataRootRelation === 'active-root' || dataRootRelation === 'inside-active-root') {
			operations.delete('writable')
		}

		const folderAccessRelation = this.#umbreld.apps.getFolderAccessPathRelation(rulePath)
		if (folderAccessRelation === 'folder-root' || folderAccessRelation === 'contains-folder-root') {
			isProtected = true
		}

		if (isProtected) {
			operations.delete('move')
			operations.delete('rename')
			operations.delete('trash')
			operations.delete('delete')
		}

		// Unshareable paths
		const isUnshareable = match(rulePath, [
			'/Trash',
			'/Apps',
			'/Apps/*',
			'/Machines',
			'/Machines/**',
			'/External',
			'/Network',
			'/Network/**',
			'/Backups',
			'/Backups/**',
		])
		if (isUnshareable || dataRootRelation) operations.delete('share')

		// External files (not external root or top level mount points)
		const isExternal = match(rulePath, ['/External/*/**'])
		const isNetwork = match(rulePath, ['/Network/*/*/**'])
		if (isExternal || isNetwork) {
			// Only allow hard delete so we don't copy to internal storage
			operations.delete('trash')
			if (!isProtected) operations.add('delete')
		}

		// Add trash specific operations
		const isTrash = match(rulePath, ['/Trash/**'])
		if (isTrash) {
			operations.delete('unarchive')
			operations.delete('share')
			operations.delete('favorite')
			operations.delete('trash')
			operations.add('restore')
			operations.add('delete')
		}

		// Members may create SMB exports only from their own private Home.
		// Favorites are account-scoped and remain available on granted paths.
		if (userId !== OWNER_USER_ID && this.ownerOfPath(virtualPath) !== userId) operations.delete('share')

		// Paths a member doesn't own are governed by the owner's share grants
		if (userId !== OWNER_USER_ID && this.ownerOfPath(virtualPath) !== userId) {
			const share = await this.memberShares.shareGrantFor(virtualPath, userId)

			// No grant covering this path: nothing is allowed. (Ancestors of shared
			// paths are traversable via list() but their entries expose no operations.)
			if (!share) return []

			// The same rules as the owner apply (protected and read-only paths
			// stay protected), minus SMB sharing and trashing, which would strand the
			// owner's files in the member's private trash, so members hard delete
			// from shares instead
			operations.delete('share')
			if (operations.has('trash')) {
				operations.delete('trash')
				operations.add('delete')
			}
		}

		// Apply the Cloud policy last so storage- and Trash-specific rules
		// cannot add a forbidden operation back.
		if (
			this.isCloudPathOverlap(virtualPath) &&
			!this.cloud.allowsRewindRestore(rewindRestoreToken, virtualPath, rewindRestoreTarget)
		) {
			for (const operation of ['move', 'rename', 'trash', 'restore', 'delete', 'unarchive'] as const) {
				operations.delete(operation)
			}
			if (this.isCloudDestinationOrDescendant(virtualPath)) operations.delete('writable')

			// The device owner may remove the exact root of a member-owned Cloud
			// download on shared storage. It is presented as an ordinary hard
			// delete; the Cloud manager stops and forgets the job atomically around
			// the filesystem removal without exposing its metadata.
			const destination = this.cloud.getDestinationAtPath(virtualPath)
			if (
				userId === OWNER_USER_ID &&
				destination?.userId !== undefined &&
				destination.userId !== OWNER_USER_ID &&
				(virtualPath.startsWith('/External/') || virtualPath.startsWith('/Network/'))
			) {
				operations.add('delete')
			}
		}

		return Array.from(operations)
	}

	// Split the extension from the file name
	// Handles complex extensions like archive.tar.gz and file.txt.gz
	splitExtension(path: string) {
		// TODO: Handle complex extensions like .tar.gz
		let extension = nodePath.extname(path)
		let name = nodePath.basename(path)
		if (extension) name = name.slice(0, -extension.length)

		// Handle tar.* extensions
		const tar = '.tar'
		if (name.endsWith(tar)) {
			name = name.slice(0, -tar.length)
			extension = `${tar}${extension}`
		}

		return {name, extension}
	}

	// Get unique name for a file or directory
	// If the path doesn't exist we return the original path.
	// If the path exists we will append a number to the end of the file name
	// until we find a unique name.
	// Note that if two operations call this soon after each other with the
	// the same path before the first one has created the file at the unique path
	// it's possible that we will return the same "unique" name for both calls.
	// We could implement some kind of cache to avoid this but it's unlikely to be an issue.
	//
	// A request passes the directory the path is in, which it holds open, and
	// that is where names are then looked for.
	async getUniqueName(
		systemPath: string,
		{maxIndex = 100, directory}: {maxIndex?: number; directory?: HeldDirectory} = {},
	) {
		// TODO: Handle complex extensions like .tar.gz
		const {name, extension} = this.splitExtension(systemPath)
		const path = nodePath.dirname(systemPath)
		const exists = (path: string) => pathEntryExists(directory ? directory.entry(nodePath.basename(path)) : path)

		let index = 2
		let uniquePath = systemPath
		while (await exists(uniquePath)) {
			if (index > maxIndex) throw new Error(`[unique-name-index-exceeded]`)
			uniquePath = nodePath.join(path, `${name} (${index})${extension ? extension : ''}`)
			index++
		}

		return uniquePath
	}

	// Re-authorize a computed destination after collision handling. A member's
	// grant may cover the requested path but not a keep-both sibling, and replacing
	// existing content must respect protected-path delete rules.
	async authorizeDestinationSystemPath(
		systemPath: string,
		userId: string,
		{
			replace = false,
			rewindRestoreToken,
			rewindRestoreTarget,
		}: {replace?: boolean; rewindRestoreToken?: symbol; rewindRestoreTarget?: string} = {},
	) {
		const virtualPath = this.systemToVirtualPath(systemPath)
		const authorizedSystemPath = await this.virtualToSystemPath(virtualPath, userId)
		// Computed destinations must round-trip to the same physical path. In
		// particular, members reserve /Users/<slug>/Trash for their separate
		// physical trash root, so a home child named Trash is not addressable.
		if (nodePath.resolve(authorizedSystemPath) !== nodePath.resolve(systemPath)) {
			throw new Error('[operation-not-allowed]')
		}
		if (!this.cloud.allowsRewindRestore(rewindRestoreToken, virtualPath, rewindRestoreTarget)) {
			await this.assertCloudMutablePath(virtualPath, userId)
		}

		if (replace && (await fse.pathExists(authorizedSystemPath))) {
			const operations = await this.getAllowedOperations(virtualPath, userId, {
				rewindRestoreToken,
				rewindRestoreTarget,
			})
			if (!operations.includes('trash') && !operations.includes('delete')) {
				throw new Error('[operation-not-allowed]')
			}
		}

		return authorizedSystemPath
	}

	// Authorize a computed destination and require its nearest existing parent
	// to be a writable directory. Uploads may create missing parent directories,
	// so checking only the immediate parent would let paths such as
	// /External/fake-drive/file.txt bypass the read-only /External root.
	async authorizeWritableDestinationSystemPath(
		systemPath: string,
		userId: string,
		{replace = false}: {replace?: boolean} = {},
	) {
		const authorizedSystemPath = await this.authorizeDestinationSystemPath(systemPath, userId, {replace})

		let existingParentSystemPath = nodePath.dirname(authorizedSystemPath)
		while (!(await pathEntryExists(existingParentSystemPath))) {
			const parentSystemPath = nodePath.dirname(existingParentSystemPath)
			if (parentSystemPath === existingParentSystemPath) throw new Error('[operation-not-allowed]')
			existingParentSystemPath = parentSystemPath
		}

		const parentStatus = await fse.stat(existingParentSystemPath)
		if (!parentStatus.isDirectory()) throw new Error('[operation-not-allowed]')

		const existingParentVirtualPath = this.systemToVirtualPath(existingParentSystemPath)
		const operations = await this.getAllowedOperations(existingParentVirtualPath, userId)
		if (!operations.includes('writable')) throw new Error('[operation-not-allowed]')

		return authorizedSystemPath
	}

	// Virtual paths are globally unique and self-contained: the owner's live under
	// the top level base directories (/Home, /Trash, /Apps, ...) and each member's
	// live under /Users/<slug> (home) and /Users/<slug>/Trash. Because the path
	// fully determines its physical location, resolution needs no ambient user id
	// and a stored path can never be orphaned from its owner. Authorization (who
	// may touch a path) is a separate concern, see ownerOfPath / virtualToSystemPath.

	// The physical directory holding a member's home / trash
	#memberHomeDirectory(slug: string) {
		return `${this.#umbreld.dataDirectory}/members/${slug}/home`
	}

	#memberTrashDirectory(slug: string) {
		return `${this.#umbreld.dataDirectory}/members/${slug}/trash`
	}

	// The physical base directory a virtual path resolves under (for containment checks)
	#physicalBaseOf(virtualPath: string): string {
		const segments = normalizePath(virtualPath).split('/').filter(Boolean)
		if (segments[0] === 'Users') {
			const slug = segments[1]
			if (!slug || !isValidSlug(slug)) throw new Error(`[invalid-base] ${virtualPath}`)
			return segments[2] === 'Trash' ? this.#memberTrashDirectory(slug) : this.#memberHomeDirectory(slug)
		}
		const basePath = this.baseDirectories.get(`/${segments[0]}`)
		if (!basePath) throw new Error(`[invalid-base] No valid base directory found for path: ${virtualPath}`)
		return basePath
	}

	// Which user owns a virtual path. Pure: /Users/<slug>/... belongs to <slug>,
	// everything else (the top level bases) belongs to the owner.
	ownerOfPath(virtualPath: string): string {
		const segments = normalizePath(virtualPath).split('/').filter(Boolean)
		if (segments[0] === 'Users' && segments[1]) return segments[1]
		return OWNER_USER_ID
	}

	// Normalize a virtual path (resolve traversal, trim trailing slash) without
	// resolving it. For modules that need to compare virtual paths safely.
	normalizeVirtualPath(virtualPath: string): string {
		return normalizePath(virtualPath)
	}

	// External and network paths write to their own mounted filesystems. Every
	// other valid Files path consumes internal storage and must share the system
	// disk upload reserve. Defaulting new base directories to internal keeps
	// upload admission fail-safe as the Files namespace grows.
	isInternalStorageVirtualPath(virtualPath: string) {
		const normalizedPath = normalizePath(virtualPath)
		this.virtualToSystemPathUnsafe(normalizedPath)

		const [base] = normalizedPath.split('/').filter(Boolean)
		return base !== 'External' && base !== 'Network'
	}

	// Map a virtual path onto the owner namespace so the same operation rules
	// (protected/readonly/trash detection) apply to members. A member's home
	// /Users/<slug> behaves like the owner's /Home and /Users/<slug>/Trash like
	// /Trash.
	#operationRulePath(virtualPath: string): string {
		const path = normalizePath(virtualPath)
		const segments = path.split('/').filter(Boolean)
		if (segments[0] !== 'Users') return path
		const rest = segments.slice(2) // drop 'Users' and the slug
		if (rest[0] === 'Trash') return `/${rest.join('/')}`
		return rest.length ? `/Home/${rest.join('/')}` : '/Home'
	}

	// Resolve a virtual path to a system path without any authorization or fs
	// validation. Sync and pure. Only for trusted internal callers (system
	// services, migrations) that operate on known paths, never on request input.
	virtualToSystemPathUnsafe(virtualPath: string) {
		// Normalize first so directory traversal can't sneak through
		// e.g: /Home/../../../../etc/passwd normalizes to /etc/passwd which has no valid base.
		virtualPath = normalizePath(virtualPath)
		if (!nodePath.posix.isAbsolute(virtualPath)) throw new Error(`[path-not-absolute]`)

		const segments = virtualPath.split('/').filter(Boolean)

		// Member paths: /Users/<slug>[/Trash]/...
		if (segments[0] === 'Users') {
			const slug = segments[1]
			if (!slug || !isValidSlug(slug)) throw new Error(`[invalid-base] ${virtualPath}`)
			if (segments[2] === 'Trash') return nodePath.join(this.#memberTrashDirectory(slug), ...segments.slice(3))
			return nodePath.join(this.#memberHomeDirectory(slug), ...segments.slice(2))
		}

		// Owner base directories
		const basePath = this.baseDirectories.get(`/${segments[0]}`)
		if (!basePath) throw new Error(`[invalid-base] No valid base directory found for path: ${virtualPath}`)
		return nodePath.join(basePath, ...segments.slice(1))
	}

	// Resolve a virtual path to a system path for a request made by `userId`.
	// Enforces authorization (the user owns the path, or the owner shared it
	// with them) and that the path doesn't lead out of what they may reach
	// through a link. `userId` is required so a request handler can't
	// accidentally skip the authorization check.
	//
	// The path it returns is still only a name. Whoever can write to a folder
	// on the way can make it lead elsewhere before it is used, so a request
	// reads and writes through holdDirectory() and holdEntry() instead.
	async virtualToSystemPath(virtualPath: string, userId: string) {
		const reach = await this.#authorize(virtualPath, userId)
		// A base directory that is not there has nothing in it to lead anywhere
		await using root = await this.#holdRoot(reach).catch((error) => {
			if (reach.root !== reach.base || (error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
			return undefined
		})
		if (root) await this.#refuseLeadingOut(root, reach)
		// Return the system path as-passed, with no link in it resolved, which
		// would change copy/move semantics
		return reach.systemPath
	}

	// Refuses a path that leads out of what the user may reach. It is followed
	// from the root, held, as far as it is there. What is missing of it is the
	// caller's to make.
	//
	// One link that leads out is let be: the last name of the path, where it
	// leads to nothing, as an app's link to a path in its own container does.
	// It can be renamed, trashed and deleted like any entry, as it always
	// could. Whether it leads to anything is asked of the kernel, through the
	// directory it is in, held. Nothing below such a link is let through, and
	// no link that leads to something.
	async #refuseLeadingOut(root: HeldDirectory, {systemPath, root: rootPath}: {systemPath: string; root: string}) {
		const path = nodePath.relative(rootPath, systemPath)
		const existing = await root.descend(path, {existing: true}).catch(async (ledOut) => {
			if (!(ledOut as Error).message.startsWith('[escapes-base]')) throw ledOut
			// The directory the last name is in has to be reached without leaving
			const entry = await root.descendToEntry(path).catch(() => {
				throw ledOut
			})
			// Only an answer that it is not there counts. The kernel gives up after
			// 40 links, two of which the path to a held directory uses up, so a
			// chain it gives up on here can still lead somewhere by its own name.
			const nothing = await fse.stat(entry.path).then(
				() => false,
				(error) => error.code === 'ENOENT' || error.code === 'ENOTDIR',
			)
			await entry.directory.close()
			if (!nothing) throw ledOut
			return undefined
		})
		await existing?.close()
	}

	// Authorizes a virtual path for a request made by `userId`. Returns its
	// system path and `root`, the top of what the user may reach there: their
	// own base directory, or the folder the owner shared with them. `base` is
	// the base directory that root is in, the owner's where it is a share.
	async #authorize(virtualPath: string, userId: string) {
		virtualPath = normalizePath(virtualPath)
		const systemPath = this.virtualToSystemPathUnsafe(virtualPath)

		// The user's own path: contained to its base directory
		if (this.ownerOfPath(virtualPath) === userId) {
			const base = this.#physicalBaseOf(virtualPath)
			return {virtualPath, systemPath, base, root: base}
		}

		// Not their path: members may access paths the owner shared with them,
		// contained to the shared folder
		const share = await this.memberShares.shareGrantFor(virtualPath, userId)
		if (!share) throw new Error(`[forbidden] '${virtualPath}'`)
		const base = this.#physicalBaseOf(share.path)
		return {virtualPath, systemPath, base, root: this.virtualToSystemPathUnsafe(share.path)}
	}

	// Holds the root of what a request may reach, or with `parent` the
	// directory the root is in.
	//
	// A base directory and the directory it is in are umbreld's own, and nobody
	// else can put a link at their names. A shared folder is somewhere among
	// the owner's files, where they can. It is reached from the owner's base
	// directory with no link followed, as the filesystem may have changed since
	// the share was saved: what was shared is the folder, and not wherever a
	// link at its name leads by now.
	async #holdRoot(
		{virtualPath, base, root}: {virtualPath: string; base: string; root: string},
		{parent = false}: {parent?: boolean} = {},
	) {
		const path = parent ? nodePath.dirname(root) : root
		if (!path.startsWith(`${base}/`)) return holdDirectory(path)
		try {
			await using owned = await holdDirectory(base)
			return await owned.descend(nodePath.relative(base, path), {followLinks: false})
		} catch {
			throw new Error(`[forbidden] '${virtualPath}'`)
		}
	}

	// Holds the directory at a virtual path open for a request made by
	// `userId`. It is authorized as virtualToSystemPath() does, and then
	// followed down from the root of what they may reach, which is held too.
	// Where that ends is somewhere they may reach, and what the request does in
	// it from there can't be led anywhere else: see HeldDirectory.
	async holdDirectory(virtualPath: string, userId: string) {
		const reach = await this.#authorize(virtualPath, userId)
		await using root = await this.#holdRoot(reach)
		return await root.descend(nodePath.relative(reach.root, reach.systemPath))
	}

	// The same for the directory at a system path, making what is missing of it
	async holdDirectoryMaking(systemPath: string, userId: string) {
		// A base directory of the user's own that is missing is umbreld's to make
		const {base, root} = await this.#authorize(this.systemToVirtualPath(systemPath), userId)
		if (root === base) await fse.ensureDir(base)
		return holdDirectoryMaking(systemPath, (existing) => this.holdDirectory(this.systemToVirtualPath(existing), userId))
	}

	// Holds open the directory that the entry at a virtual path is in, for a
	// request made by `userId`, and names the entry through it. The entry is
	// whatever has that name when its path is used. With `followEntry`, one that
	// is a link is followed, to the entry it leads to among what they may reach.
	//
	// Without, a link is an entry like any other and is not followed. One that
	// leads out of what they may reach is still refused, whatever is asked of
	// it, as virtualToSystemPath() refuses it.
	async holdEntry(virtualPath: string, userId: string, {followEntry = false}: {followEntry?: boolean} = {}) {
		const reach = await this.#authorize(virtualPath, userId)
		const {systemPath, root} = reach
		const entry = await (async () => {
			if (systemPath !== root) {
				await using held = await this.#holdRoot(reach)
				const entry = await held.descendToEntry(nodePath.relative(root, systemPath), {followEntry})
				try {
					const isLink = !followEntry && (await fse.lstat(entry.path).catch(() => undefined))?.isSymbolicLink()
					if (isLink) await this.#refuseLeadingOut(held, reach)
				} catch (error) {
					await entry.directory.close()
					throw error
				}
				return entry
			}
			// The root itself is an entry of a directory they may not reach.
			// Through it they can act on the root, by its name, and nothing else.
			const directory = await this.#holdRoot(reach, {parent: true})
			const name = nodePath.basename(root)
			// What was shared is a folder. Anything else at its name was not.
			const shared = root !== reach.base
			if (shared && !(await fse.lstat(directory.entry(name)).catch(() => undefined))?.isDirectory()) {
				await directory.close()
				throw new Error(`[forbidden] '${reach.virtualPath}'`)
			}
			return {directory, name, path: directory.entry(name)}
		})()
		// `isRoot`: the entry is the top of what they may reach, which is a folder
		const isRoot = systemPath === root
		return {...entry, systemPath, isRoot, [Symbol.asyncDispose]: () => entry.directory.close()}
	}

	// Authorize and open one file for streaming. Callers stream only from the
	// descriptor, which stays the file that was authorized whatever happens to
	// its path. A link is refused unless `followLinks`, and then it is followed
	// to a file the user may reach. With `expectedRevision`, the file opened
	// has to be the one the caller knows by it, and is refused if it is another.
	async openFileForRead(
		virtualPath: string,
		userId: string,
		{followLinks = false, expectedRevision}: {followLinks?: boolean; expectedRevision?: PublishedFileRevision} = {},
	): Promise<AuthorizedReadFile> {
		virtualPath = normalizePath(virtualPath)
		await using entry = await this.holdEntry(virtualPath, userId, {followEntry: followLinks})
		// What is shared is a folder, so nothing at its name is a file to read,
		// whatever is put there by the time it is opened
		if (entry.isRoot) throw new Error('[not-a-file]')
		const handle = await open(entry.path, constants.O_RDONLY | constants.O_NONBLOCK | constants.O_NOFOLLOW)
		try {
			const stats = await handle.stat({bigint: true})
			if (!stats.isFile()) throw new Error('[not-a-file]')
			if (expectedRevision && !matchesPublishedRevision(stats, expectedRevision)) throw new Error('[revision-mismatch]')
			const {systemPath} = entry
			return {handle, stats, virtualPath, systemPath, name: nodePath.basename(systemPath)}
		} catch (error) {
			await handle.close().catch(() => {})
			throw error
		}
	}

	// Convert a system path back to its virtual path. Pure and self-contained.
	systemToVirtualPath(systemPath: string) {
		systemPath = normalizePath(systemPath)

		// Member paths: <data>/members/<slug>/home|trash/...
		const membersRoot = `${this.#umbreld.dataDirectory}/members/`
		if (systemPath.startsWith(membersRoot)) {
			const [slug, kind, ...tail] = systemPath.slice(membersRoot.length).split('/')
			const rest = tail.join('/')
			if (kind === 'trash') return normalizePath(`/Users/${slug}/Trash/${rest}`)
			if (kind === 'home') return normalizePath(`/Users/${slug}/${rest}`)
		}

		// Owner base directories. The path is normalized, so a prefix check is
		// enough. This runs for every file event, where path.relative() was the
		// main cost of a large burst.
		for (const [baseDirectory, basePath] of this.baseDirectories) {
			if (systemPath === basePath) return baseDirectory
			if (systemPath.startsWith(`${basePath}/`)) return `${baseDirectory}${systemPath.slice(basePath.length)}`
		}

		throw new Error(`[invalid-path] Path '${systemPath}' is not within any base directory`)
	}

	// Get view preferences. Scoped per account so a member changing their sort
	// order or view doesn't affect the owner (or other members).
	async getViewPreferences(userId: string = OWNER_USER_ID): Promise<ViewPreferences> {
		const viewPreferences = await this.#umbreld.user.getAccountViewPreferences(userId)
		return {...DEFAULT_VIEW_PREFERENCES, ...viewPreferences}
	}

	// Update view preferences for an account
	async updateViewPreferences(
		newViewPreferences: Partial<ViewPreferences>,
		userId: string = OWNER_USER_ID,
	): Promise<ViewPreferences> {
		const currentViewPreferences = await this.getViewPreferences(userId)
		const updatedViewPreferences = {...currentViewPreferences, ...newViewPreferences}
		// Save the new preferences to the account-scoped store
		await this.#umbreld.user.setAccountViewPreferences(userId, updatedViewPreferences)
		return updatedViewPreferences
	}
}

// Match a path against a list of glob patterns
function match(path: string, patterns: string[]) {
	// TODO: Cache Regex creation if perf becomes an issue
	return patterns.some((pattern) => minimatch(path, pattern, {dot: true}))
}

// Resolve traversals and always trim trailing trash
// Member user id slugs are safe single path segments: start with a letter, then
// letters/digits/dashes. Usable as a directory name and can't contain traversal.
export function isValidSlug(slug: string): boolean {
	return /^[A-Za-z][A-Za-z0-9-]*$/.test(slug)
}

export function isPathInsideOrEqual(basePath: string, candidatePath: string): boolean {
	const relativePath = nodePath.relative(basePath, candidatePath)
	return relativePath === '' || (!relativePath.startsWith('..') && !nodePath.isAbsolute(relativePath))
}

export async function resolveRealPathForValidation(systemPath: string): Promise<string> {
	const absolutePath = nodePath.resolve(systemPath)
	const deepestExistingPath = await getDeepestExistingPath(absolutePath)
	// Where the kernel takes it. A walk of the path here that reads each link
	// as text, as fs-extra's is, takes `..` off a path before following what
	// comes before it, and reads a link that is not text as another. Either
	// can find a path in here that leads out.
	const location = await realpath(deepestExistingPath, {encoding: 'buffer'})
	const deepestExistingRealPath = location.toString()
	// Where it is has to be text to be compared as text
	if (!Buffer.from(deepestExistingRealPath).equals(location)) throw new Error(`[escapes-base] '${systemPath}'`)
	const missingTail = nodePath.relative(deepestExistingPath, absolutePath)
	return nodePath.resolve(deepestExistingRealPath, missingTail)
}

export async function assertSystemPathInsideBase(
	systemPath: string,
	basePath: string,
	{virtualPath = systemPath, baseLabel = basePath}: {virtualPath?: string; baseLabel?: string} = {},
) {
	const [baseRealPath, candidateRealPath] = await Promise.all([
		resolveRealPathForValidation(basePath),
		resolveRealPathForValidation(systemPath),
	])
	if (!isPathInsideOrEqual(baseRealPath, candidateRealPath)) {
		throw new Error(`[escapes-base] '${virtualPath}' escapes '${baseLabel}'`)
	}
	return {baseRealPath, candidateRealPath}
}

export function pathsOverlap(first: string, second: string) {
	return first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`)
}

async function isMountpoint(systemPath: string) {
	return (await $({reject: false})`mountpoint -q ${systemPath}`).exitCode === 0
}

async function isExternalFilesystemMountedAt(filesystemUuid: string, systemMountPath: string) {
	const result = await $({reject: false})`findmnt --noheadings --output UUID --target ${systemMountPath}`
	return result.exitCode === 0 && result.stdout.trim() === filesystemUuid
}

// Matches `//`, and `.` or `..` path segments
const NON_CANONICAL_PATH = /\/\/|(^|\/)\.{1,2}(\/|$)/

export function normalizePath(path: string) {
	// Most paths, such as every file event's, are already canonical
	if (path.length > 1 && !path.endsWith('/') && !NON_CANONICAL_PATH.test(path)) return path

	// Reduce `.`, `..` and multiple slashes to their canonical form
	const normalized = nodePath.posix.normalize(path)

	// Trim trailing slash, except for the root directory
	if (normalized === '/') return normalized
	return normalized.endsWith('/') ? normalized.slice(0, -1) : normalized
}

function isTrashClaimManifest(value: unknown): value is TrashClaimManifest {
	if (!value || typeof value !== 'object') return false
	const manifest = value as Record<string, unknown>
	if (manifest.version !== 1 || typeof manifest.originalSystemPath !== 'string') return false
	const revision = manifest.revision
	if (!revision || typeof revision !== 'object') return false
	const fields = revision as Record<string, unknown>
	return (
		typeof fields.inode === 'string' &&
		typeof fields.size === 'number' &&
		Number.isSafeInteger(fields.size) &&
		fields.size >= 0 &&
		typeof fields.modifiedNs === 'string' &&
		typeof fields.ctimeNs === 'string'
	)
}

function trashClaimPaths(systemPath: string) {
	const claimId = createHash('sha256').update(systemPath).digest('hex').slice(0, 32)
	const directory = nodePath.dirname(systemPath)
	return {
		claimSystemPath: nodePath.join(directory, `.${claimId}${TRASH_CLAIM_SUFFIX}`),
		manifestSystemPath: nodePath.join(directory, `.${claimId}${TRASH_CLAIM_MANIFEST_SUFFIX}`),
	}
}

function trashClaimManifestTemporaryPath(manifestSystemPath: string) {
	return `${manifestSystemPath}.tmp${TRASH_CLAIM_SUFFIX}`
}

async function* walkTrashClaimManifests(rootSystemPath: string): AsyncGenerator<string> {
	const directories = [rootSystemPath]
	while (directories.length > 0) {
		const directory = directories.pop()!
		let handle
		try {
			handle = await fse.opendir(directory)
		} catch {
			continue
		}
		try {
			for await (const entry of handle) {
				const systemPath = nodePath.join(directory, entry.name)
				if (entry.isDirectory()) directories.push(systemPath)
				else if (entry.isFile() && entry.name.endsWith(TRASH_CLAIM_MANIFEST_SUFFIX)) yield systemPath
			}
		} catch {
			// A disappearing or unreadable subtree cannot invalidate claims in other
			// directories. Leave it for the next startup sweep and keep walking.
		}
	}
}

function matchesPublishedRevision(stats: BigIntStats | undefined, revision: PublishedFileRevision) {
	return (
		stats?.isFile() === true &&
		stats.ino.toString() === revision.inode &&
		Number(stats.size) === revision.size &&
		stats.mtimeNs.toString() === revision.modifiedNs
	)
}

function isMemberTrashRoot(virtualPath: string) {
	const segments = virtualPath.split('/').filter(Boolean)
	return segments.length === 3 && segments[0] === 'Users' && isValidSlug(segments[1]) && segments[2] === 'Trash'
}

// For an operation with nothing to do where a directory is gone: holding it
// then gives nothing in place of failing
function unlessMissing(error: unknown) {
	const {code} = error as NodeJS.ErrnoException
	if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
	return undefined
}

// Unlike fs-extra's pathExists(), lstat sees dangling symlinks. A dangling
// symlink still occupies its directory entry and must never be offered as a
// unique destination that a later write could follow.
async function pathEntryExists(path: string) {
	try {
		await fse.lstat(path)
		return true
	} catch (error) {
		if ((error as NodeJS.ErrnoException).code === 'ENOENT') return false
		throw error
	}
}

// Given a file path will return the deepest existing path.
async function getDeepestExistingPath(path: string) {
	// Resolve the input to an absolute path
	let currentPath = nodePath.resolve(path)

	while (true) {
		// Check if the current path exists
		if (await fse.pathExists(currentPath)) return currentPath

		// Move up one level in the path hierarchy
		const parentPath = nodePath.dirname(currentPath)

		// If we're at the root and it doesn't exist, throw an error cos
		// something really bad has happened and we're gonna infinite loop.
		if (parentPath === currentPath) throw new Error(`[cant-find-root] Can't validate path if entire tree doesn't exist`)

		currentPath = parentPath
	}
}

// Where a command that copies sees what it copies and the directory the copy
// is made in
const COPY_FROM = '/copy/from'
const COPY_TO = '/copy/to'

// Wrap with our own method with nicer error handling
async function move(sourceSystemPath: string, targetSystemPath: string, {overwrite = false} = {}) {
	return fse.move(sourceSystemPath, targetSystemPath, {overwrite}).catch((error) => {
		const message = error?.message || ''
		if (message.includes('ENOENT')) throw new Error('[source-not-exists]')
		if (message.includes('dest already exists')) throw new Error('[destination-already-exists]')
		if (message.includes('subdirectory of itself')) throw new Error('[subdir-of-self]')
		throw new Error(`[move-failed] ${error?.message}`)
	})
}

// Stream the contents of a directory
// Optionally recurse into subdirectories
export async function* getDirectoryStream(directory: string, options?: {recursive?: boolean}) {
	// We have to use any here because @tsconfig/node22 types are incorrect and don't recognise options.recursive
	const directoryListing = await fse.opendir(directory, options as any)
	try {
		// Again we need any due to incorrect types
		for await (const file of directoryListing) yield nodePath.join((file as any).parentPath, file.name)
	} finally {
		// Ensure the directory is closed if we error
		directoryListing.close().catch(() => {})
	}
}
