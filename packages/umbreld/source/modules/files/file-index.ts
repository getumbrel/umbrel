import nodePath from 'node:path'
import {Worker, type WorkerOptions} from 'node:worker_threads'

import fse from 'fs-extra'

import {
	DEFAULT_WATCHER_BULK_THRESHOLD,
	type FileIndexLogger,
	type FileIndexRoot,
	type IndexedDirectorySize,
	type IndexedEntry,
	type SearchCandidate,
	type WatcherChange,
} from './file-index-engine.ts'
import type {PublishedFileRevision, ThumbnailReference} from './file-index-enrichment.ts'
import {PHOTOS_THUMBNAIL_VARIANTS, type ThumbnailVariant} from './thumbnail-support.ts'
import type {PeopleChange} from '../photos/people.ts'
import type {SearchRead, SearchReadResult} from '../search/types.ts'
import type {
	PhotoAlbum,
	PhotoBackupCloudIdentity,
	PhotoBackupLocation,
	PhotoFilter,
	PhotoIndexingProgress,
	PhotoIndexingState,
	PhotoItemDetail,
	PhotoItem,
	PhotoLibrarySharing,
	PhotoPerson,
	PhotoPersonSuggestion,
	PhotoScopeMode,
	PhotoSharingChange,
	PhotoSource,
	PhotoSummary,
} from '../photos/types.ts'
import type {ResolvedItem} from '../photos/repository.ts'
import {
	deserializeError,
	type FileIndexNotificationMethod,
	type FileIndexRequestMethod,
	type FileIndexWorkerData,
	type FileIndexWorkerInboundMessage,
	type FileIndexWorkerOutboundMessage,
} from './file-index-worker-protocol.ts'

const DEFAULT_WORKER_RESTART_DELAY_MS = 1000
const MAX_WORKER_RESTART_DELAY_MS = 60_000
// Opening the worker can include a transactional schema migration over every
// indexed entry. Keep startup bounded, but allow large existing indexes enough
// time to migrate on slower disks (1.1 million entries takes ~25 seconds).
const DEFAULT_WORKER_BOOT_TIMEOUT_MS = 10 * 60_000
const DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS = 30_000

type WorkerFactory = (url: URL, options: WorkerOptions) => Worker

export type FileIndexOptions = {
	dataDirectory: string
	logger: FileIndexLogger
	hiddenFiles: string[]
	hiddenExtensions: string[]
	reconciliationIntervalMs?: number
	recoveryRetryMs?: number
	watcherBulkThreshold?: number
	batchSize?: number
	// The running umbreld version. Enrichment that gave up is retried once per release.
	release?: string
	onPhotosChange?: (accountIds: string[], only?: 'people') => void
	onPhotosIndexingProgress?: (progress: PhotoIndexingProgress[]) => void
}

export type FileIndexRuntime = {
	createWorker?: WorkerFactory
	workerRestartDelayMs?: number
	workerBootTimeoutMs?: number
	workerShutdownTimeoutMs?: number
}

type PendingRequest = {
	generation: number
	resolve: (result: unknown) => void
	reject: (error: unknown) => void
}

type ReadyWaiter = {
	generation: number
	resolve: () => void
	reject: (error: unknown) => void
}

export default class FileIndex {
	readonly logger: FileIndexLogger
	readonly databasePath: string

	#indexDirectory: string
	#thumbnailDirectory: string
	#workerData: FileIndexWorkerData
	#createWorker: WorkerFactory
	#workerRestartDelayMs: number
	#workerBootTimeoutMs: number
	#workerShutdownTimeoutMs: number
	#watcherBulkThreshold: number
	#worker?: Worker
	#workerGeneration = 0
	#workerThreadId?: number
	#workerReady = false
	#readyWaiter?: ReadyWaiter
	#launch?: Promise<void>
	#restartTimer?: ReturnType<typeof setTimeout>
	#restartAttempts = 0
	#nextRequestId = 1
	#pendingRequests = new Map<number, PendingRequest>()
	#roots = new Map<string, FileIndexRoot>()
	#available = false
	#started = false
	#stopping = false
	#backgroundReconciliationStarted = false
	#enabledThumbnailVariants = new Set<ThumbnailVariant>()
	#onPhotosChange?: (accountIds: string[], only?: 'people') => void
	#onPhotosIndexingProgress?: (progress: PhotoIndexingProgress[]) => void
	#rebuild?: Promise<void>

	constructor(
		{
			dataDirectory,
			logger,
			hiddenFiles,
			hiddenExtensions,
			reconciliationIntervalMs,
			recoveryRetryMs,
			watcherBulkThreshold = DEFAULT_WATCHER_BULK_THRESHOLD,
			batchSize,
			release,
			onPhotosChange,
			onPhotosIndexingProgress,
		}: FileIndexOptions,
		{
			createWorker = (url, options) => new Worker(url, options),
			workerRestartDelayMs = DEFAULT_WORKER_RESTART_DELAY_MS,
			workerBootTimeoutMs = DEFAULT_WORKER_BOOT_TIMEOUT_MS,
			workerShutdownTimeoutMs = DEFAULT_WORKER_SHUTDOWN_TIMEOUT_MS,
		}: FileIndexRuntime = {},
	) {
		this.logger = logger
		this.#indexDirectory = nodePath.join(dataDirectory, 'file-index')
		this.#thumbnailDirectory = nodePath.join(dataDirectory, 'thumbnails')
		this.databasePath = nodePath.join(this.#indexDirectory, 'index.db')
		this.#workerData = {
			dataDirectory,
			hiddenFiles: [...hiddenFiles],
			hiddenExtensions: [...hiddenExtensions],
			reconciliationIntervalMs,
			recoveryRetryMs,
			watcherBulkThreshold,
			batchSize,
			release,
		}
		this.#createWorker = createWorker
		this.#workerRestartDelayMs = workerRestartDelayMs
		this.#workerBootTimeoutMs = workerBootTimeoutMs
		this.#workerShutdownTimeoutMs = workerShutdownTimeoutMs
		this.#watcherBulkThreshold = watcherBulkThreshold
		this.#onPhotosChange = onPhotosChange
		this.#onPhotosIndexingProgress = onPhotosIndexingProgress
	}

	get available() {
		return this.#available
	}

	get workerThreadId() {
		return this.#workerThreadId
	}

	async start() {
		if (this.#started) return this.#launch
		this.#started = true
		this.#stopping = false
		await this.#launchWorker()
	}

	// Resolves once the worker launch in progress, if any, has finished. The index
	// may still be unavailable afterwards if the launch failed.
	async waitForLaunch() {
		await this.#launch
	}

	async #launchWorker() {
		if (this.#launch) return this.#launch
		const launch = this.#bootWorker().catch((error) => {
			if (!this.#stopping) {
				this.logger.error('Failed to start file index worker', error)
				this.#scheduleRestart()
			}
		})
		this.#launch = launch
		try {
			await launch
		} finally {
			if (this.#launch === launch) this.#launch = undefined
		}
	}

	async #bootWorker() {
		if (!this.#started || this.#stopping || this.#worker) return
		const generation = ++this.#workerGeneration
		const worker = this.#createWorker(new URL('./file-index-worker.ts', import.meta.url), {
			workerData: this.#workerData,
			execArgv: [],
			name: 'file-index',
		})
		this.#worker = worker
		this.#workerReady = false
		worker.on('message', (message: FileIndexWorkerOutboundMessage) => this.#handleMessage(worker, generation, message))
		worker.on('error', (error) => {
			if (this.#worker === worker && !this.#stopping) this.logger.error('File index worker error', error)
		})
		worker.once('exit', (code) => this.#handleExit(worker, generation, code))

		try {
			await withTimeout(
				(async () => {
					await new Promise<void>((resolve, reject) => {
						this.#readyWaiter = {generation, resolve, reject}
					})
					await this.#requestFor(worker, generation, 'setRoots', [[...this.#roots.values()]])
					await this.#requestFor(worker, generation, 'start', [])
					if (this.#enabledThumbnailVariants.size > 0) {
						await this.#requestFor(worker, generation, 'enableThumbnailVariants', [[...this.#enabledThumbnailVariants]])
					}
				})(),
				this.#workerBootTimeoutMs,
				'File index worker startup timed out',
			)
			// Before any background work starts: the models are not to read a
			// library whose owner has had them leave it alone
			if (!this.#modelWork) this.#notifyFor(worker, generation, 'setModelWork', [false])
			if (this.#excludedFolders.length > 0) {
				this.#notifyFor(worker, generation, 'setExcludedFolders', [this.#excludedFolders])
			}
			if (!this.#filmsExcluded) this.#notifyFor(worker, generation, 'setFilmsExcluded', [false])
			if (!this.#modelsOnGpu) this.#notifyFor(worker, generation, 'setModelsOnGpu', [false])
			if (this.#backgroundReconciliationStarted) {
				this.#notifyFor(worker, generation, 'startBackgroundReconciliation', [])
			}
			this.#workerReady = true
			this.#restartAttempts = 0
			this.logger.log(`Started file index worker thread ${this.#workerThreadId}`)
		} catch (error) {
			if (this.#detachWorker(worker, generation, error)) {
				// terminate() can't interrupt a long SQLite statement, so the worker can
				// take as long as that statement does to exit. Log the failure now
				// rather than only once it has.
				if (!this.#stopping) this.logger.error('File index worker failed to start, waiting for it to exit', error)
				await worker.terminate().catch(() => {})
			}
			throw error
		}
	}

	#handleMessage(worker: Worker, generation: number, message: FileIndexWorkerOutboundMessage) {
		if (this.#worker !== worker || this.#workerGeneration !== generation) return
		switch (message.type) {
			case 'ready':
				this.#workerThreadId = message.threadId
				if (this.#readyWaiter?.generation === generation) {
					this.#readyWaiter.resolve()
					this.#readyWaiter = undefined
				}
				return
			case 'availability':
				this.#available = message.available
				return
			case 'photos-change':
				if (message.only) this.#onPhotosChange?.(message.accountIds, message.only)
				else this.#onPhotosChange?.(message.accountIds)
				return
			case 'photos-indexing-progress':
				this.#onPhotosIndexingProgress?.(message.progress)
				return
			case 'response': {
				const pending = this.#pendingRequests.get(message.id)
				if (!pending || pending.generation !== generation) return
				this.#pendingRequests.delete(message.id)
				if ('error' in message) pending.reject(deserializeError(message.error))
				else pending.resolve(message.result)
				return
			}
			case 'log': {
				const error = message.error ? deserializeError(message.error) : undefined
				if (message.level === 'error') this.logger.error(message.message ?? '', error)
				else if (message.level === 'verbose') this.logger.verbose(message.message ?? '')
				else this.logger.log(message.message)
			}
		}
	}

	#handleExit(worker: Worker, generation: number, code: number) {
		const error = new Error(`File index worker exited with code ${code}`)
		if (!this.#detachWorker(worker, generation, error)) return
		if (!this.#stopping) {
			this.logger.error('File index worker stopped unexpectedly', error)
			this.#scheduleRestart()
		}
	}

	#detachWorker(worker: Worker, generation: number, error: unknown) {
		if (this.#worker !== worker || this.#workerGeneration !== generation) return false
		this.#worker = undefined
		this.#workerThreadId = undefined
		this.#workerReady = false
		this.#available = false
		if (this.#readyWaiter?.generation === generation) {
			this.#readyWaiter.reject(error)
			this.#readyWaiter = undefined
		}
		for (const [id, pending] of this.#pendingRequests) {
			if (pending.generation !== generation) continue
			this.#pendingRequests.delete(id)
			pending.reject(error)
		}
		return true
	}

	#scheduleRestart() {
		if (!this.#started || this.#stopping || this.#worker || this.#restartTimer) return
		const delay = Math.min(this.#workerRestartDelayMs * 2 ** this.#restartAttempts, MAX_WORKER_RESTART_DELAY_MS)
		this.#restartAttempts++
		this.#restartTimer = setTimeout(() => {
			this.#restartTimer = undefined
			void this.#launchWorker()
		}, delay)
	}

	#request<T>(method: FileIndexRequestMethod, args: unknown[]): Promise<T> {
		const worker = this.#worker
		if (!worker || !this.#workerReady) return Promise.reject(new Error('File index worker is unavailable'))
		return this.#requestFor(worker, this.#workerGeneration, method, args) as Promise<T>
	}

	#requestFor(worker: Worker, generation: number, method: FileIndexRequestMethod, args: unknown[]) {
		if (this.#worker !== worker || this.#workerGeneration !== generation) {
			return Promise.reject(new Error('File index worker is unavailable'))
		}
		const id = this.#nextRequestId++
		const message: FileIndexWorkerInboundMessage = {type: 'request', id, method, args}
		return new Promise<unknown>((resolve, reject) => {
			this.#pendingRequests.set(id, {generation, resolve, reject})
			try {
				worker.postMessage(message)
			} catch (error) {
				this.#pendingRequests.delete(id)
				reject(error)
			}
		})
	}

	#notify(method: FileIndexNotificationMethod, args: unknown[]) {
		const worker = this.#worker
		if (worker && this.#workerReady) this.#notifyFor(worker, this.#workerGeneration, method, args)
	}

	#notifyFor(worker: Worker, generation: number, method: FileIndexNotificationMethod, args: unknown[]) {
		if (this.#worker !== worker || this.#workerGeneration !== generation) return
		const message: FileIndexWorkerInboundMessage = {type: 'notification', method, args}
		try {
			worker.postMessage(message)
		} catch (error) {
			this.logger.error(`Failed to notify file index worker about '${method}'`, error)
		}
	}

	async setRoots(roots: FileIndexRoot[]) {
		this.#roots = new Map(roots.map((root) => [root.virtualPath, {...root}]))
		if (this.#workerReady) await this.#request('setRoots', [[...this.#roots.values()]])
	}

	async addRoot(root: FileIndexRoot) {
		this.#roots.set(root.virtualPath, {...root})
		if (this.#workerReady) await this.#request('addRoot', [root])
	}

	async removeRoot(virtualPath: string) {
		this.#roots.delete(virtualPath)
		if (this.#workerReady) await this.#request('removeRoot', [virtualPath])
	}

	startBackgroundReconciliation() {
		this.#backgroundReconciliationStarted = true
		this.#notify('startBackgroundReconciliation', [])
	}

	// Whether the models read the library so that it is found by what is in
	// it. A worker that starts later is told as it starts.
	#modelWork = true
	setModelWork(enabled: boolean) {
		this.#modelWork = enabled
		if (this.#workerReady) this.#notify('setModelWork', [enabled])
	}

	// The folders the models leave alone, by their virtual paths. A worker
	// that starts later is told as it starts.
	#excludedFolders: string[] = []
	setExcludedFolders(paths: string[]) {
		this.#excludedFolders = paths
		if (this.#workerReady) this.#notify('setExcludedFolders', [paths])
	}

	// Whether the models leave films and episodes alone. A worker that starts
	// later is told as it starts.
	#filmsExcluded = true
	setFilmsExcluded(excluded: boolean) {
		this.#filmsExcluded = excluded
		if (this.#workerReady) this.#notify('setFilmsExcluded', [excluded])
	}

	// Whether the models read on a GPU. A worker that starts later is told as
	// it starts.
	#modelsOnGpu = true
	setModelsOnGpu(allowed: boolean) {
		this.#modelsOnGpu = allowed
		if (this.#workerReady) this.#notify('setModelsOnGpu', [allowed])
	}

	// Has the models read the whole library again (see Search#reanalyze)
	async rebuildSearchIndex() {
		await this.#request('rebuildSearchIndex', [])
	}

	scheduleFullReconciliation(reason: string) {
		this.#notify('scheduleFullReconciliation', [reason])
	}

	async reconcileAll(reason: string) {
		if (!this.#workerReady) return
		await this.#request('reconcileAll', [reason])
	}

	async reconcileRoot(virtualPath: string, reason: string) {
		if (!this.#workerReady) return
		await this.#request('reconcileRoot', [virtualPath, reason])
	}

	// `identity` is the file a thumbnail may be made of, whatever is at the
	// path: its device and inode, as `device:inode`
	async ensureThumbnail(systemPath: string, variant?: ThumbnailVariant, identity?: string) {
		return this.#request<ThumbnailReference>('ensureThumbnail', [systemPath, variant, identity])
	}

	async photosRegisterUpload(
		accountId: string,
		systemPath: string,
		hash: Buffer,
		expectedRevision: PublishedFileRevision,
		albumId?: string,
	) {
		return this.#request<{status: 'imported'; itemId: string; uploadedItemId: string}>('photosRegisterUpload', [
			accountId,
			systemPath,
			hash,
			expectedRevision,
			albumId,
		])
	}

	async photosUpsertBackupSource(
		accountId: string,
		sourceId: string,
		name: string,
		createdAt: number,
		platform?: string,
	) {
		return this.#request<boolean>('photosUpsertBackupSource', [accountId, sourceId, name, createdAt, platform])
	}

	async photosRegisterBackupResource(
		accountId: string,
		sourceId: string,
		resourceKey: string,
		systemPath: string,
		hash: Buffer,
		expectedRevision: PublishedFileRevision,
		originalFilename?: string,
		sourceCreationDate?: number,
		cloud?: PhotoBackupCloudIdentity,
	) {
		return this.#request<{resourceKey: string; path: string; bytes: number}>('photosRegisterBackupResource', [
			accountId,
			sourceId,
			resourceKey,
			systemPath,
			hash,
			expectedRevision,
			originalFilename,
			sourceCreationDate,
			cloud,
		])
	}

	async photosRecordMatchedBackupResources(
		accountId: string,
		sourceId: string,
		matches: Array<{
			resourceKey: string
			hash: Buffer
			originalFilename?: string
			sourceCreationDate?: number
			cloud?: PhotoBackupCloudIdentity
		}>,
	) {
		return this.#request<string[]>('photosRecordMatchedBackupResources', [accountId, sourceId, matches])
	}

	async photosBackupSourceContentLocations(accountId: string, sourceId: string, hash: Buffer) {
		return this.#request<PhotoBackupLocation[]>('photosBackupSourceContentLocations', [accountId, sourceId, hash])
	}

	async photosBackupCloudIdentityMatches(accountId: string, sourceId: string, identities: PhotoBackupCloudIdentity[]) {
		const matches = await this.#request<
			Array<
				PhotoBackupCloudIdentity & {
					contentHash: Uint8Array
					originalFilename?: string
					locations: PhotoBackupLocation[]
				}
			>
		>('photosBackupCloudIdentityMatches', [accountId, sourceId, identities])
		return matches.map((match) => ({...match, contentHash: Buffer.from(match.contentHash)}))
	}

	async photosAttachBackupCloudIdentities(
		accountId: string,
		sourceId: string,
		resources: Array<PhotoBackupCloudIdentity & {resourceKey: string}>,
	) {
		return this.#request<number>('photosAttachBackupCloudIdentities', [accountId, sourceId, resources])
	}

	async photosConfirmedBackupResources(accountId: string, sourceId: string, resourceKeys: string[]) {
		const resources = await this.#request<
			Array<{
				resourceKey: string
				contentHash: Uint8Array
				path?: string
				bytes?: number
				revision?: {device: string; inode: string; size: number; modifiedNs: string; ctimeNs: string}
			}>
		>('photosConfirmedBackupResources', [accountId, sourceId, resourceKeys])
		// A Buffer crosses the worker boundary as a plain Uint8Array
		return resources.map((resource) => ({...resource, contentHash: Buffer.from(resource.contentHash)}))
	}

	async photosPrepareUpload(accountId: string, hash: Buffer, albumId?: string) {
		return this.#request<{status: 'new'} | {status: 'duplicate'; itemId: string}>('photosPrepareUpload', [
			accountId,
			hash,
			albumId,
		])
	}

	async getExistingThumbnail(systemPath: string, variant?: ThumbnailVariant) {
		if (!this.#workerReady) return
		return this.#request<ThumbnailReference | undefined>('getExistingThumbnail', [systemPath, variant])
	}

	async enableThumbnailVariants(variants: ThumbnailVariant[]) {
		for (const variant of variants) this.#enabledThumbnailVariants.add(variant)
		if (!this.#workerReady) return
		await this.#request('enableThumbnailVariants', [variants])
	}

	async initializePhotos(accountId?: string) {
		for (const variant of PHOTOS_THUMBNAIL_VARIANTS) this.#enabledThumbnailVariants.add(variant)
		return this.#request<boolean>('initializePhotos', [accountId])
	}

	async photosSummary(accountId: string, mine = false) {
		return this.#request<PhotoSummary>('photosSummary', [accountId, mine])
	}

	async photosIndexingState(accountId: string) {
		return this.#request<PhotoIndexingState>('photosIndexingState', [accountId])
	}

	async photosListItems(accountId: string, filter: PhotoFilter, cursor: string | undefined, limit: number) {
		return this.#request<{items: PhotoItem[]; total?: number; nextCursor?: string}>('photosListItems', [
			accountId,
			filter,
			cursor,
			limit,
		])
	}

	async photosSearch<R extends SearchRead>(accountId: string, request: R) {
		return this.#request<SearchReadResult[R['type']]>('photosSearch', [accountId, request])
	}

	async photosMapPoints(accountId: string, filter: PhotoFilter) {
		return this.#request<Uint8Array>('photosMapPoints', [accountId, filter])
	}

	async photosGetItem(accountId: string, id: string, deleted = false, includeHidden = false) {
		return this.#request<PhotoItemDetail | undefined>('photosGetItem', [accountId, id, deleted, includeHidden])
	}

	async photosNeighbors(accountId: string, id: string, filter: PhotoFilter) {
		return this.#request<{prevId?: string; nextId?: string} | undefined>('photosNeighbors', [accountId, id, filter])
	}

	async photosSetFavorite(accountId: string, ids: string[], favorite: boolean) {
		return this.#request<number>('photosSetFavorite', [accountId, ids, favorite])
	}

	async photosSetHidden(accountId: string, ids: string[], hidden: boolean) {
		return this.#request<number>('photosSetHidden', [accountId, ids, hidden])
	}

	async photosHasHidden(accountId: string) {
		return this.#request<boolean>('photosHasHidden', [accountId])
	}

	async photosResolveItems(accountId: string, ids: string[], includeHidden = false) {
		return this.#request<ResolvedItem[]>('photosResolveItems', [accountId, ids, includeHidden])
	}

	async photosResolveItemFiles(accountId: string, ids: string[] | undefined, rootKind: 'home' | 'trash') {
		return this.#request<Array<{id: string; path: string; revision: PublishedFileRevision}>>('photosResolveItemFiles', [
			accountId,
			ids,
			rootKind,
		])
	}

	async photosResolveLiveCompanion(accountId: string, id: string, includeHidden = false) {
		return this.#request<ResolvedItem | undefined>('photosResolveLiveCompanion', [accountId, id, includeHidden])
	}

	async photosListAlbums(accountId: string) {
		return this.#request<PhotoAlbum[]>('photosListAlbums', [accountId])
	}

	async photosListPeople(accountId: string, hidden: boolean) {
		return this.#request<PhotoPerson[]>('photosListPeople', [accountId, hidden])
	}

	async photosListHiddenPeople(accountId: string) {
		return this.#request<PhotoPerson[]>('photosListHiddenPeople', [accountId])
	}

	async photosCountPeoplePhotos(accountId: string, ids: string[], hidden: boolean) {
		return this.#request<{count: number; kept: number}>('photosCountPeoplePhotos', [accountId, ids, hidden])
	}

	async photosSetPeoplePhotosHidden(accountId: string, ids: string[], hidden: boolean) {
		return this.#request<number>('photosSetPeoplePhotosHidden', [accountId, ids, hidden])
	}

	async photosListPersonSuggestions(accountId: string) {
		return this.#request<PhotoPersonSuggestion[]>('photosListPersonSuggestions', [accountId])
	}

	async photosChangePeople(accountId: string, change: PeopleChange) {
		return this.#request<boolean>('photosChangePeople', [accountId, change])
	}

	async photosCreateAlbum(accountId: string, name: string, ids?: string[]) {
		return this.#request<PhotoAlbum>('photosCreateAlbum', [accountId, name, ids])
	}

	async photosRenameAlbum(accountId: string, id: string, name: string) {
		return this.#request<number>('photosRenameAlbum', [accountId, id, name])
	}

	async photosSetAlbumCover(accountId: string, id: string, itemId?: string) {
		return this.#request<number>('photosSetAlbumCover', [accountId, id, itemId])
	}

	async photosDeleteAlbum(accountId: string, id: string) {
		return this.#request<number>('photosDeleteAlbum', [accountId, id])
	}

	async photosAddAlbumItems(accountId: string, id: string, ids: string[]) {
		return this.#request<number>('photosAddAlbumItems', [accountId, id, ids])
	}

	async photosRemoveAlbumItems(accountId: string, id: string, ids: string[]) {
		return this.#request<number>('photosRemoveAlbumItems', [accountId, id, ids])
	}

	async photosChangeSharing(accountId: string, change: PhotoSharingChange) {
		return this.#request<boolean>('photosChangeSharing', [accountId, change])
	}

	async photosLibrarySharing(accountId: string) {
		return this.#request<PhotoLibrarySharing>('photosLibrarySharing', [accountId])
	}

	async photosAccountSharing(accountId: string) {
		return this.#request<{albums: number; libraries: number}>('photosAccountSharing', [accountId])
	}

	async photosAddAccount(accountId: string) {
		return this.#request<number>('photosAddAccount', [accountId])
	}

	async photosPruneSharingAccounts(accountIds: string[]) {
		return this.#request<boolean>('photosPruneSharingAccounts', [accountIds])
	}

	async photosListSources(accountId: string) {
		return this.#request<PhotoSource[]>('photosListSources', [accountId])
	}

	async photosUpdateSource(accountId: string, id: string, scope?: {mode: PhotoScopeMode; paths: string[]}) {
		return this.#request<PhotoSource | undefined>('photosUpdateSource', [accountId, id, scope])
	}

	async photosSourceRemovalItemCount(accountId: string, id: string) {
		return this.#request<{items: number; trashed: number}>('photosSourceRemovalItemCount', [accountId, id])
	}

	async photosSourceRemovalFiles(accountId: string, id: string) {
		return this.#request<Array<{id: string; path: string; revision: PublishedFileRevision}>>(
			'photosSourceRemovalFiles',
			[accountId, id],
		)
	}

	async photosRemoveSource(accountId: string, id: string, keepItems: boolean) {
		return this.#request<boolean>('photosRemoveSource', [accountId, id, keepItems])
	}

	async matchesThumbnail(systemPath: string, kind: string, key: string, variant: string) {
		if (!this.#workerReady) return false
		return this.#request<boolean>('matchesThumbnail', [systemPath, kind, key, variant])
	}

	noteWatcherChanges(virtualPath: string, events: readonly WatcherChange[]) {
		if (!this.#started || !this.#workerReady || events.length === 0) return
		if (events.length >= this.#watcherBulkThreshold) {
			this.#notify('noteWatcherBurst', [virtualPath])
			return
		}
		this.#notify('noteWatcherChanges', [virtualPath, events])
	}

	async reconcilePath(systemPath: string) {
		if (!this.#workerReady) return
		await this.#request('reconcilePath', [systemPath])
	}

	async reconcileCreatedDirectory(systemPath: string) {
		if (!this.#workerReady) return
		await this.#request('reconcileCreatedDirectory', [systemPath])
	}

	async removePath(systemPath: string) {
		if (!this.#workerReady) return
		await this.#request('removePath', [systemPath])
	}

	async movePath(sourceSystemPath: string, destinationSystemPath: string) {
		if (!this.#workerReady) return
		await this.#request('movePath', [sourceSystemPath, destinationSystemPath])
	}

	async movePathRequired(sourceSystemPath: string, destinationSystemPath: string) {
		if (!this.#workerReady) throw new Error('[file-index-unavailable]')
		await this.#request('movePath', [sourceSystemPath, destinationSystemPath])
	}

	async createUmbrelDatabaseBackup(destinationPath: string) {
		await this.#request('createUmbrelDatabaseBackup', [destinationPath])
	}

	async getEntryByVirtualPath(virtualPath: string) {
		if (!this.#workerReady) return undefined
		return this.#request<IndexedEntry | undefined>('getEntryByVirtualPath', [virtualPath])
	}

	async getEntryBySystemPath(systemPath: string) {
		if (!this.#workerReady) return undefined
		return this.#request<IndexedEntry | undefined>('getEntryBySystemPath', [systemPath])
	}

	async searchCandidates(virtualRoot: string, query: string, maxResults: number) {
		return this.#request<SearchCandidate[]>('searchCandidates', [virtualRoot, query, maxResults])
	}

	async recentCandidates(virtualRoot: string, maxResults: number, excludedDirectoryNames: readonly string[] = []) {
		return this.#request<SearchCandidate[]>('recentCandidates', [virtualRoot, maxResults, excludedDirectoryNames])
	}

	async directorySizes(virtualPaths: readonly string[]) {
		if (!this.#workerReady) return []
		return this.#request<IndexedDirectorySize[]>('directorySizes', [virtualPaths])
	}

	async status() {
		if (!this.#workerReady) {
			return {
				available: false,
				readers: {threadIds: [] as number[], active: 0, queued: 0},
				schemaVersion: 0,
				entryCount: 0,
				enrichment: {
					eligibleEntries: 0,
					hashedEntries: 0,
					pendingHashes: 0,
					hashFailures: 0,
					uniqueContents: 0,
					readyThumbnails: 0,
					thumbnailFailures: 0,
				},
				roots: [],
				workerThreadId: undefined,
			}
		}
		const status = await this.#request<{
			available: boolean
			schemaVersion: number
			readers: {threadIds: number[]; active: number; queued: number}
			entryCount: number
			enrichment: {
				eligibleEntries: number
				hashedEntries: number
				pendingHashes: number
				hashFailures: number
				uniqueContents: number
				readyThumbnails: number
				thumbnailFailures: number
			}
			roots: Array<{
				virtualPath: string
				state: 'warming' | 'ready' | 'degraded'
				scanGeneration: number
				lastSuccessfulScanAt?: number
				lastError?: string
			}>
		}>('status', [])
		return {...status, workerThreadId: this.#workerThreadId}
	}

	async rebuild() {
		if (this.#rebuild) return this.#rebuild
		const rebuild = this.#performRebuild()
		this.#rebuild = rebuild
		try {
			await rebuild
		} finally {
			if (this.#rebuild === rebuild) this.#rebuild = undefined
		}
	}

	async #performRebuild() {
		this.logger.log('Rebuilding file index and enrichment artifacts')
		await this.stop()
		try {
			await Promise.all([fse.remove(this.#indexDirectory), fse.remove(this.#thumbnailDirectory)])
		} finally {
			// Do not leave the index offline if either disposable directory could
			// not be removed. A regular reconciliation can still repair stale state.
			await this.start()
			this.startBackgroundReconciliation()
		}
		this.logger.log('Recreated file index; full reconciliation and enrichment started')
	}

	async stop() {
		if (!this.#started) return
		this.#stopping = true
		this.#started = false
		this.#available = false
		if (this.#restartTimer) clearTimeout(this.#restartTimer)
		this.#restartTimer = undefined
		const launch = this.#launch
		if (launch) {
			const worker = this.#worker
			if (worker) {
				const generation = this.#workerGeneration
				this.#detachWorker(worker, generation, new Error('File index worker stopped during startup'))
				this.logger.log('Terminating file index worker that is still starting')
				await worker.terminate().catch(() => {})
				this.logger.log('Terminated file index worker')
			}
			await launch
		}
		const worker = this.#worker
		if (worker) {
			const generation = this.#workerGeneration
			await withTimeout(
				this.#requestFor(worker, generation, 'stop', []),
				this.#workerShutdownTimeoutMs,
				'File index worker shutdown timed out',
			).catch((error) => {
				this.logger.error('Failed to stop file index worker cleanly', error)
			})
			await worker.terminate().catch((error) => {
				this.logger.error('Failed to terminate file index worker', error)
			})
			this.#detachWorker(worker, generation, new Error('File index worker stopped'))
		}
		this.#worker = undefined
		this.#workerThreadId = undefined
		this.#workerReady = false
		this.#backgroundReconciliationStarted = false
	}
}

async function withTimeout<T>(promise: Promise<T>, timeoutMs: number, message: string) {
	let timeout: ReturnType<typeof setTimeout> | undefined
	try {
		return await Promise.race([
			promise,
			new Promise<never>((_, reject) => {
				timeout = setTimeout(() => reject(new Error(message)), timeoutMs)
			}),
		])
	} finally {
		if (timeout) clearTimeout(timeout)
	}
}

export type {FileIndexRoot, IndexedEntry, SearchCandidate} from './file-index-engine.ts'
