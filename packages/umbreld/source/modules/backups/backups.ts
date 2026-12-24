import {createHash} from 'node:crypto'
import {statfs} from 'node:fs/promises'
import os from 'node:os'
import nodePath from 'node:path'
import {setTimeout} from 'node:timers/promises'

import BetterSqlite3 from 'better-sqlite3'
import {execa, type ExecaError, type ExecaChildProcess} from 'execa'
import fse from 'fs-extra'
import pQueue from 'p-queue'
import prettyBytes from 'pretty-bytes'

import randomToken from '../../modules/utilities/random-token.ts'
import {copyWithProgress} from '../utilities/copy-with-progress.ts'
import {sandboxed} from '../utilities/sandbox.ts'

// TODO: These should be refactored into proper umbreld modules
import {getSystemDiskUsage} from '../system/system.ts'
import {setSystemStatus} from '../system/routes.ts'
import {reboot} from '../system/system.ts'
import {BACKUP_RESTORE_FIRST_START_FLAG} from '../../constants.ts'
import type Umbreld from '../../index.ts'
import type {ProgressStatus} from '../apps/schema.ts'
import {OWNER_USER_ID} from '../user/constants.ts'

type Backup = {
	// Our internal id in the format: <repositoryId>:<snapshotId>
	id: string
	time: number
	size: number
}

type BackupProgress = {
	repositoryId: string
	percent: number
}

// RestoreStatus extends ProgressStatus with optional restore-specific fields
// ProgressStatus includes: running: boolean, progress: number (0-100), description: string, error: boolean | string
export type RestoreStatus = ProgressStatus & {
	backupId?: string
	bytesPerSecond?: number
	secondsRemaining?: number
}

export type BackupsInProgress = BackupProgress[]

const constrainedKopiaCacheFilesystemInodes = 5_000_000
export const UMBREL_DATABASE_BACKUP_DIRECTORY = '.umbrel-backup'
export const UMBREL_DATABASE_BACKUP_FILENAME = 'umbrel.db'

function validateUmbrelDatabaseBackup(databasePath: string) {
	let database: BetterSqlite3.Database | undefined
	try {
		database = new BetterSqlite3(databasePath, {readonly: true, fileMustExist: true})
		const result = database.pragma('quick_check') as Array<Record<string, unknown>>
		if (result.length !== 1 || Object.values(result[0] ?? {})[0] !== 'ok') {
			throw new Error('[backup-database-invalid] Umbrel database backup failed SQLite quick_check')
		}
	} finally {
		database?.close()
	}
}

export function kopiaCacheSizeFlagsForInodes(totalInodes: number) {
	if (totalInodes <= 0 || totalInodes > constrainedKopiaCacheFilesystemInodes) return []

	return [
		'--content-cache-size-mb=500',
		'--content-cache-size-limit-mb=1000',
		'--metadata-cache-size-mb=1000',
		'--metadata-cache-size-limit-mb=2000',
	]
}

const GIB = 1024 ** 3

// The oldest snapshots are removed once free space on the backup location drops
// below this, and removal carries on until it is back above the target. The gap
// between the two stops pruning from running on every backup.
const PRUNE_TRIGGER_MIN_BYTES = 5 * GIB
const PRUNE_TARGET_MIN_BYTES = 10 * GIB
const PRUNE_TRIGGER_FRACTION = 0.05
const PRUNE_TARGET_FRACTION = 0.1
const PRUNE_MAX_WAVES = 5

export type RepositoryVolume = {capacity: number; available: number}

// A network share reports a capacity of zero, or an available larger than the
// capacity, when the server is confused. Pruning on those numbers would delete
// history for no reason, so they are treated as unknown.
export function hasKnownVolume({capacity, available}: RepositoryVolume) {
	if (![capacity, available].every((value) => Number.isFinite(value))) return false
	return capacity > 0 && available >= 0 && available <= capacity
}

export function pruneTriggerBytes(capacity: number) {
	return Math.max(PRUNE_TRIGGER_MIN_BYTES, capacity * PRUNE_TRIGGER_FRACTION)
}

export function pruneTargetBytes(capacity: number) {
	return Math.max(PRUNE_TARGET_MIN_BYTES, capacity * PRUNE_TARGET_FRACTION)
}

// How many of the oldest snapshots to remove in one wave, given how many bytes
// are needed. Snapshots are oldest first, and the newest `keepNewest` are never
// counted. Space is only reclaimed once kopia maintenance runs, and less of it
// than the sum of the snapshot sizes is reclaimed when snapshots share data, so
// a wave removes at most half of what it could and repeated waves converge.
export function snapshotsToDeleteInWave(snapshots: {size: number}[], neededBytes: number, keepNewest = 1) {
	const deletable = Math.max(0, snapshots.length - keepNewest)
	if (deletable === 0 || neededBytes <= 0) return 0

	const mostInOneWave = Math.max(1, Math.ceil(deletable / 2))
	let count = 0
	let estimated = 0
	while (count < deletable && count < mostInOneWave && estimated < neededBytes) {
		estimated += Math.max(0, snapshots[count].size)
		count++
	}

	return count
}

export default class Backups {
	#umbreld: Umbreld
	logger: Umbreld['logger']
	internalMountPath: string
	backupRoot: string
	backupsInProgress: BackupsInProgress = []
	restoreStatus: RestoreStatus = {
		running: false,
		progress: 0,
		description: '',
		error: false,
		// backupId, bytesPerSecond, and secondsRemaining are undefined by default
	}
	running = false
	startedAt?: number
	backupInterval = 1000 * 60 * 60 // 1 hour
	backupJobPromise?: Promise<void>
	backupQueue = new pQueue({concurrency: 1})
	kopiaQueue = new pQueue({concurrency: 1})
	backupDirectoryName = 'Umbrel Backup.backup'
	umbrelDatabaseBackupDirectory: string
	umbrelDatabaseBackupPath: string
	runningKopiaProcesses: ExecaChildProcess[] = []

	constructor(umbreld: Umbreld) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(name.toLocaleLowerCase())
		this.internalMountPath = nodePath.join(umbreld.dataDirectory, 'backup-mounts')
		this.backupRoot = umbreld.files.getBaseDirectory('/Backups')
		this.umbrelDatabaseBackupDirectory = nodePath.join(umbreld.dataDirectory, UMBREL_DATABASE_BACKUP_DIRECTORY)
		this.umbrelDatabaseBackupPath = nodePath.join(this.umbrelDatabaseBackupDirectory, UMBREL_DATABASE_BACKUP_FILENAME)
	}

	async start() {
		this.logger.log('Starting backups')
		this.running = true
		this.startedAt = Date.now()

		// Cleanup any left over backup mounts
		await this.unmountAll().catch((error) => this.logger.error('Error unmounting backups', error))
		await this.releaseUmbrelDatabaseBackup().catch((error) =>
			this.logger.error('Error cleaning up the Umbrel database backup staging directory', error),
		)

		// Fire off background backup process
		this.backupJobPromise = this.backupOnInterval().catch((error) =>
			this.logger.error('Error running backups on interval', error),
		)
	}

	async stop() {
		this.logger.log('Stopping backups')
		this.running = false

		const ONE_SECOND = 1000

		// Cleanup any currently mounted backups (up to 5s)
		await Promise.race([
			setTimeout(ONE_SECOND * 5),
			(async () => {
				this.logger.log('Cleaning up mounts')
				await this.unmountAll().catch((error) => this.logger.error('Error unmounting backups', error))
			})(),
		])

		// Kill any running kopia processes
		for (const process of this.runningKopiaProcesses) process.kill('SIGTERM', {forceKillAfterTimeout: ONE_SECOND * 3})

		// Wait for any backup jobs (up to 5s)
		await Promise.race([
			setTimeout(ONE_SECOND * 5),
			(async () => {
				this.logger.log('Waiting for any backup job to finish')
				if (this.backupJobPromise) await this.backupJobPromise.catch(() => {})
				await Promise.allSettled(this.runningKopiaProcesses)
			})(),
		])
	}

	// Run backups in background
	async backupOnInterval() {
		this.logger.log('Scheduling backups interval')
		let lastRun = Date.now()
		while (this.running) {
			await setTimeout(100)
			const userExists = await this.#umbreld.user.exists()
			const shouldRun = userExists && !this.restoreStatus.running && Date.now() - lastRun >= this.backupInterval
			if (!shouldRun) continue
			lastRun = Date.now()

			this.logger.log('Running backups interval')
			const repositories = await this.getRepositories().catch((error) => {
				this.logger.error('Error getting repositories', error)
				return []
			})

			// Run each backup
			for (const repository of repositories) {
				// Skip if we're shutting down
				if (!this.running) break

				// Skip if we already have a backup in progress
				const isAlreadyBackingUp = this.backupsInProgress.some((progress) => progress.repositoryId === repository.id)
				if (isAlreadyBackingUp) {
					this.logger.log(`Backup already in progress for ${repository.path}`)
				} else {
					await this.backup(repository.id).catch((error) =>
						this.logger.error(`Error backing up ${repository.id}`, error),
					)
				}

				// Alert the user if backups have failed for over 24 hours
				const {lastBackup} = await this.getRepository(repository.id)
				const hoursSinceLastBackup = (Date.now() - (lastBackup || this.startedAt!)) / (1000 * 60 * 60)
				if (hoursSinceLastBackup > 24) {
					this.logger.error(`Backup for ${repository.path} has not run in over 24 hours`)
					await this.#umbreld.notifications.add(`backups-failing:${repository.id}`).catch(() => {})
				}
			}

			this.logger.log('Backups interval complete')
		}
	}

	// Get repositories
	async getRepositories() {
		return (await this.#umbreld.store.get('backups.repositories')) || []
	}

	// Get repository by id
	async getRepository(id: string) {
		const repositories = await this.getRepositories()
		const repository = repositories.find((repository) => repository.id === id)
		if (!repository) throw new Error(`Repository ${id} not found`)
		return repository
	}

	// Run a kopia command
	// We just default to bypassing the queue to effectively disable it now. It was causing blocking problems.
	// We can carefully re-enable it in select places in the future if we need to.
	//
	// A repository is on a drive or a share that anyone with access to it can
	// have changed, so kopia runs sandboxed. It is root, which reading every
	// file being backed up needs, with no network: every repository is a
	// directory. It sees the repository, its own config and cache, and for a
	// backup what it backs up. Only mounting a backup runs unsandboxed,
	// because a mount made in a sandbox stays in it.
	async kopia(
		flags: string[] = [],
		{
			repositoryPath,
			readablePaths = [],
			sandbox = true,
			onOutput,
			bypassQueue = true,
		}: {
			repositoryPath?: string
			readablePaths?: string[]
			sandbox?: boolean
			onOutput?: (output: string) => void
			bypassQueue?: boolean
		} = {},
	) {
		// Refuse to spawn new kopia processes until backups has started (it starts last
		// during boot, after the API is already up) and once we're shutting down
		if (!this.running) {
			if (this.startedAt === undefined) throw new Error('[backups-starting] Backups are still starting')
			throw new Error('[shutting-down] Refusing to spawn new kopia processes')
		}

		const spawnKopiaProcess = async () => {
			// Keep the cache and logs on the data directory's filesystem. /kopia lives on
			// the data partition which on Raspberry Pi installs is too small to hold the cache.
			const cacheDirectory = `${this.#umbreld.dataDirectory}/kopia/cache`
			const configDirectory = '/kopia/config'
			const env = {
				KOPIA_CHECK_FOR_UPDATES: 'false',
				XDG_CACHE_HOME: cacheDirectory,
				XDG_CONFIG_HOME: configDirectory,
			}

			// Spawn process
			let process: ExecaChildProcess
			if (sandbox) {
				// Only what is there can be shown to a sandbox. These are kopia's
				// own, closed to everyone else as kopia makes them.
				await Promise.all([fse.ensureDir(cacheDirectory, 0o700), fse.ensureDir(configDirectory, 0o700)])
				// A repository that isn't there is left out, for kopia to report
				// as it always has
				const repository = repositoryPath && (await fse.pathExists(repositoryPath)) ? [repositoryPath] : []
				process = sandboxed(
					'kopia',
					flags,
					{
						network: false,
						gpu: false,
						// kopia names each backup after the user who made it, and
						// finds this one's name here
						readablePaths: [...readablePaths, '/etc/passwd'],
						writablePaths: [configDirectory, cacheDirectory, ...repository],
						user: 'root',
					},
					{env},
				)
			} else {
				process = execa('kopia', flags, {env})
			}

			// Store reference to running process
			this.runningKopiaProcesses.push(process)
			// Remove the process reference once the process is no longer running
			process
				.finally(() => (this.runningKopiaProcesses = this.runningKopiaProcesses.filter((p) => p !== process)))
				.catch(() => {}) // Swallow errors here to avoid unhandled promise rejections (they should be handled by the caller)

			// Pipe output to verbose logger and optional onOutput handler
			const handleOutput = (data: Buffer) => {
				const line = data.toString()
				this.logger.verbose(line.trim())
				onOutput?.(line)
			}
			process.stdout?.on('data', (data) => handleOutput(data))
			process.stderr?.on('data', (data) => handleOutput(data))

			// Return process promise
			return process
		}
		// Ensure we only run one kopia process at a time
		return bypassQueue ? spawnKopiaProcess() : this.kopiaQueue.add(spawnKopiaProcess)
	}

	// Create a repository
	async createRepository(virtualPath: string, password: string) {
		const createNew = true
		return this.addRepository(virtualPath, password, createNew)
	}

	// Connect to existing repository
	async connectToExistingRepository(virtualPath: string, password: string) {
		const createNew = false
		return this.addRepository(virtualPath, password, createNew)
	}

	// Add a repository to the store and connect to it
	// Conditionally creates a new repository if createNew is true
	async addRepository(virtualPath: string, password: string, createNew = true) {
		virtualPath = nodePath.join(virtualPath, this.backupDirectoryName)

		// Check we have either a network share or external drive
		const systemPath = await this.#umbreld.files.virtualToSystemPath(virtualPath, OWNER_USER_ID).catch(() => '')
		const isNetworkPath = systemPath.startsWith(this.#umbreld.files.getBaseDirectory('/Network'))
		const isExternalPath = systemPath.startsWith(this.#umbreld.files.getBaseDirectory('/External'))
		if (!isNetworkPath && !isExternalPath) throw new Error(`Invalid path ${virtualPath}`)

		// TODO: We might also want to store some kind of unique identifier like filesystem uuid. Otherwise
		// a different destination mounted at the same path could be used as the destination. Or if there
		// are two external drives "Untitled" and "Untitled (2)" that are then mounted in different orders
		// we won't be able to resolve the path.

		// Derive 128 bit hex string from password
		// This is not key stretching, key stretching is handled internally by kopia with scrypt.
		// This is just to avoid keeping plain text passwords around in the store.
		password = createHash('sha256').update(password).digest('hex').slice(0, 16)

		// Derive unique id from path
		const id = createHash('sha256').update(virtualPath).digest('hex').slice(0, 8)

		// Create kopia repository if we're creating a new one
		if (createNew) {
			this.logger.log(`Creating repository ${id}`)

			// Create the directory
			await fse.mkdir(systemPath, {recursive: false}).catch((error) => {
				if (error.code === 'EEXIST') throw new Error(`Repository already exists at ${virtualPath}`)
				throw error
			})
			await this.#umbreld.files.chownSystemPath(systemPath).catch(() => {}) // Might throw on fs without chown

			// Create the kopia repository
			// TODO: Investigate all the possible options here
			await this.kopia(
				[
					'repository',
					'create',
					'filesystem',
					// Location to backup the data to
					`--path=${systemPath}`,
					// Path to local config file for this repository
					// These don't seem to need to be persisted. If you nuke them they
					// get recreated the next time we connect.
					`--config-file=/kopia/config/${id}.config`,
					// Password for the repository
					`--password=${password}`,
					// Kopia stamps the creating user@host as the repository's maintenance owner and
					// only runs automatic maintenance when the connecting user@host matches it.
					// Use the same hostname override as connect() so they always match.
					'--override-hostname=umbrel',
				],
				{repositoryPath: systemPath},
			)
		}

		// Update the store
		await this.#umbreld.store.getWriteLock(async ({set}) => {
			const repositories = await this.getRepositories()

			// Sanity check to prevent dupes but this shouldn't ever happen because
			// the repository creation should fail
			const repositoryExists = repositories.some((existingRepository) => existingRepository.id === id)
			if (!repositoryExists) repositories.push({id, path: virtualPath, password})

			await set('backups.repositories', repositories)
		})

		// Connect to repository
		await this.connect(id).catch(async (error) => {
			// If connecting fails when setting up an existing repository it means the details are incorrect.
			// Clean up and remove it from the store.
			const isConnectingToExistingRepository = !createNew
			if (isConnectingToExistingRepository) await this.forgetRepository(id).catch(() => {})
			throw error
		})

		this.logger.log(`Connected to repository ${id}`)
		return id
	}

	// Forget a repository
	async forgetRepository(repositoryId: string) {
		this.logger.log(`Forgetting repository ${repositoryId}`)

		// TODO: Ideally we would unmount any mounts we have from this repository but we
		// don't really have a clean way to do that with the current architecture. Probably
		// fine for now.

		await this.#umbreld.store.getWriteLock(async ({set}) => {
			let repositories = await this.getRepositories()
			repositories = repositories.filter((repository) => repository.id !== repositoryId)
			await set('backups.repositories', repositories)
		})

		this.logger.log(`Forgot repository ${repositoryId}`)
	}

	// Restore a backup
	async restoreBackup(backupId: string) {
		if (this.restoreStatus.running) throw new Error('[in-progress] Restore already in progress')
		let success = false

		// Check we have enough free space to restore the backup
		const backup = await this.getBackup(backupId)
		const diskUsage = await getSystemDiskUsage(this.#umbreld)
		const buffer = 1024 * 1024 * 1024 * 5 // 5GB
		const neededSpace = backup.size + buffer
		if (diskUsage.available < neededSpace) throw new Error('[not-enough-space] Not enough free space to restore backup')

		this.logger.log(`Restoring backup ${backupId}`)
		setSystemStatus('restoring')
		const temporaryData = `${this.#umbreld.dataDirectory}/.temporary-migration`
		const finalData = `${this.#umbreld.dataDirectory}/import`

		// Set restore status to running and emit operation status event
		this.restoreStatus = {
			running: true,
			progress: 0,
			description: 'Restoring backup',
			error: false,
			backupId,
			bytesPerSecond: 0,
		}
		this.#umbreld.eventBus.emit('backups:restore-progress', this.restoreStatus)

		try {
			// If mount fails, finally will emit failure state that UI can handle in the restore cover
			const backupDirectoryName = await this.mountBackup(backupId)
			const internalBackupMountpoint = nodePath.join(this.internalMountPath, backupDirectoryName)

			// Copy over data dir from previous install to temp dir while preserving permissions.
			// The directory is made first so that it is all the copy can write to.
			await fse.remove(temporaryData)
			await fse.mkdir(temporaryData)
			let previousProgress: number
			await copyWithProgress(`${internalBackupMountpoint}/`, temporaryData, (progress) => {
				this.restoreStatus.progress = progress.progress
				this.restoreStatus.bytesPerSecond = progress.bytesPerSecond
				this.restoreStatus.secondsRemaining = progress.secondsRemaining
				this.#umbreld.eventBus.emit('backups:restore-progress', this.restoreStatus)
				// Only log whole percents to avoid spamming the logs
				const wholeProgress = Math.floor(this.restoreStatus.progress)
				if (previousProgress !== wholeProgress) {
					previousProgress = wholeProgress
					this.logger.log(`Restored ${wholeProgress}% of backup`)
				}
			})
			// rsync can exit successfully after its last parseable progress sample is 99%.
			// Normalize the completed copy before the final restore work and reboot so
			// subscribers reliably observe the transfer reaching 100%.
			if (this.restoreStatus.progress !== 100) {
				this.restoreStatus.progress = 100
				this.restoreStatus.secondsRemaining = 0
				this.#umbreld.eventBus.emit('backups:restore-progress', this.restoreStatus)
				this.logger.log(`Restored 100% of backup`)
			}
			await this.promoteUmbrelDatabaseBackup(temporaryData)
			// We mark that the next boot is the first start after a backup restore.
			// Cloud uses this marker on the next boot to pause restored syncs before
			// they can run, so failing to persist it must fail the restore.
			await fse.ensureFile(`${temporaryData}/${BACKUP_RESTORE_FIRST_START_FLAG}`)
			await fse.move(temporaryData, finalData, {overwrite: true})
			success = true
		} finally {
			if (!success) {
				// Best-effort cleanup on failure (non-blocking to not delay status updates)
				// - Remove temp data to prevent disk space leaks if user never retries
				// - Remove any mounts to avoid any issues with retries
				fse.remove(temporaryData).catch(() => {})
				this.unmountAll().catch(() => {})

				// Emit failure status
				this.restoreStatus = {
					running: false,
					progress: 0,
					description: 'Restore failed',
					error: 'Restore failed',
					// backupId, bytesPerSecond, secondsRemaining are undefined
				}
				this.#umbreld.eventBus.emit('backups:restore-progress', this.restoreStatus)
			}

			// Reset system status to 'running' on failure, or always in test mode (no reboot)
			if (!success || process.env.UMBRELD_RESTORE_SKIP_REBOOT === 'true') setSystemStatus('running')
		}

		if (success) {
			this.restoreStatus = {
				running: false,
				progress: 100,
				description: 'Restore complete',
				error: false,
			}
			this.#umbreld.eventBus.emit('backups:restore-progress', this.restoreStatus)

			// Dirty hack to allow us to test restore without rebooting
			if (process.env.UMBRELD_RESTORE_SKIP_REBOOT !== 'true') {
				this.logger.log(`Rebooting into newly recovered data`)
				setSystemStatus('restarting')
				await this.#umbreld.stop().catch(() => {})
				await reboot()
			}
		}

		return
	}

	// Connect to a repository
	// We must be connected to a repository before we can backup to it
	private async connect(repositoryId: string) {
		const repository = await this.getRepository(repositoryId)
		const cacheSizeFlags = await this.kopiaCacheSizeFlags()

		const systemPath = this.#umbreld.files.virtualToSystemPathUnsafe(repository.path)
		await this.kopia(
			[
				'repository',
				'connect',
				'filesystem',
				// Location to backup the data to
				`--path=${systemPath}`,
				// Path to local config file for this repository
				// These don't seem to need to be persisted. If you nuke them they
				// get recreated the next time we connect.
				`--config-file=/kopia/config/${repository.id}.config`,
				// Password for the repository
				`--password=${repository.password}`,
				// Force the hostname to 'umbrel' so backups always match the same host.
				// Without this if you start backing up, then change your hostname, then
				// continue to backup, kopia will see these as backups originating from
				// different machines.
				'--override-hostname=umbrel',
				...cacheSizeFlags,
			],
			{repositoryPath: systemPath},
		)
		return systemPath
	}

	// Small fixed-inode filesystems can be exhausted by kopia's many cache files.
	// Preserve kopia's defaults on larger filesystems where a bigger cache improves
	// performance, and only apply conservative limits to constrained filesystems.
	private async kopiaCacheSizeFlags() {
		try {
			const {files: totalInodes} = await statfs(this.#umbreld.dataDirectory)
			return kopiaCacheSizeFlagsForInodes(totalInodes)
		} catch (error) {
			this.logger.error('Error inspecting data filesystem for kopia cache limits', error)
			return []
		}
	}

	// Wrapper for kopia commands that interact with a repository
	async repository(
		repositoryId: string,
		flags: string[] = [],
		{
			readablePaths,
			sandbox,
			onOutput,
			bypassQueue = true,
		}: {
			readablePaths?: string[]
			sandbox?: boolean
			onOutput?: (output: string) => void
			bypassQueue?: boolean
		} = {},
	) {
		// Check we're connected to the repository
		// We technically only need to connect once, but there's no downside to connecting
		// once we're already connected. This also conveniently means we auto retry connecting
		// to repos that weren't accessible before.
		const repositoryPath = await this.connect(repositoryId)

		// Run the command
		return this.kopia([...flags, `--config-file=/kopia/config/${repositoryId}.config`], {
			repositoryPath,
			readablePaths,
			sandbox,
			onOutput,
			bypassQueue,
		})
	}

	// Get size of a repository
	async getRepositorySize(repositoryId: string) {
		const repository = await this.getRepository(repositoryId)

		// Get the used size of the repository
		const stats = await this.repository(repository.id, ['content', 'stats', '--raw'])
		const sizeLinePattern = 'Total Packed: '
		const sizeLine = stats.stdout.split('\n').find((line) => line.startsWith(sizeLinePattern)) || ''
		const used = Number(sizeLine.replace(sizeLinePattern, '').split(' ')[0])

		// Get the capacity and available space of the repository
		const status = await this.repository(repository.id, ['repository', 'status', '--json'])
		const {capacity, available} = JSON.parse(status.stdout).volume
		return {used, capacity, available}
	}

	// Every snapshot in a repository, oldest first. Unlike listBackups() the
	// source is kept, so pruning can leave alone snapshots this device did not
	// make, and the id is kopia's own.
	private async listSnapshots(repositoryId: string) {
		const repository = await this.getRepository(repositoryId)
		const snapshots = await this.repository(repository.id, ['snapshot', 'list', '--json'])

		const parsed = JSON.parse(snapshots.stdout) as Array<{
			id: string
			startTime: string
			stats?: {totalSize?: string | number}
			source?: {host: string; userName: string; path: string}
		}>
		return parsed.sort((a, b) => new Date(a.startTime).getTime() - new Date(b.startTime).getTime())
	}

	// Just the capacity and free space of the backup location, without the
	// content stats getRepositorySize() also gathers for the UI.
	private async getRepositoryVolume(repositoryId: string): Promise<RepositoryVolume> {
		const repository = await this.getRepository(repositoryId)
		const status = await this.repository(repository.id, ['repository', 'status', '--json'])
		const {capacity, available} = JSON.parse(status.stdout).volume as RepositoryVolume
		return {capacity, available}
	}

	// Remove the oldest snapshots, and reclaim their space, when the backup
	// location is running low. Returns 'insufficient' when even the most recent
	// snapshot does not fit, so the caller can say so instead of trying to back
	// up forever into a destination that is too small.
	private async ensureFreeSpace(repositoryId: string): Promise<'ok' | 'pruned' | 'insufficient'> {
		const repository = await this.getRepository(repositoryId)

		let volume = await this.getRepositoryVolume(repository.id)
		if (!hasKnownVolume(volume)) {
			this.logger.log(`Not pruning ${repository.path}: its free space cannot be read`)
			return 'ok'
		}
		if (volume.available >= pruneTriggerBytes(volume.capacity)) return 'ok'

		// A repository that was connected to rather than created can hold
		// snapshots of another machine. Only this device's are ever removed, and
		// one that holds none of them is not ours to touch.
		const snapshots = (await this.listSnapshots(repository.id)).filter(
			(snapshot) => snapshot.source?.host === 'umbrel' && snapshot.source?.path === this.#umbreld.dataDirectory,
		)
		if (snapshots.length === 0) {
			this.logger.log(`Not pruning ${repository.path}: it holds no backups from this device`)
			return 'ok'
		}
		if (snapshots.length === 1) return 'insufficient'

		this.logger.log(
			`${repository.path} is low on space (${prettyBytes(volume.available)} free). Removing its oldest backups`,
		)

		for (let wave = 0; wave < PRUNE_MAX_WAVES; wave++) {
			const target = pruneTargetBytes(volume.capacity)
			const sized = snapshots.map((snapshot) => ({size: Number(snapshot.stats?.totalSize ?? 0)}))
			const count = snapshotsToDeleteInWave(sized, target - volume.available)
			if (count === 0) break

			const oldest = snapshots.splice(0, count)
			this.logger.log(`Removing ${oldest.length} backup(s) from ${repository.path}`)
			for (const snapshot of oldest) {
				await this.repository(repository.id, ['snapshot', 'delete', snapshot.id, '--delete'])
			}

			// Deleting a snapshot frees nothing until maintenance drops the data
			// that no snapshot refers to any more. It failing is not fatal: the
			// maintenance kopia runs after the next backup reclaims it too.
			await this.repository(repository.id, ['maintenance', 'run', '--full']).catch((error) =>
				this.logger.error(`Error running maintenance for ${repository.path}`, error),
			)

			volume = await this.getRepositoryVolume(repository.id)
			if (!hasKnownVolume(volume)) return 'pruned'
			if (volume.available >= target) return 'pruned'
		}

		return volume.available >= pruneTriggerBytes(volume.capacity) ? 'pruned' : 'insufficient'
	}

	async prepareUmbrelDatabaseBackup() {
		await fse.remove(this.umbrelDatabaseBackupDirectory)
		await fse.ensureDir(this.umbrelDatabaseBackupDirectory)
		try {
			await this.#umbreld.files.fileIndex.createUmbrelDatabaseBackup(this.umbrelDatabaseBackupPath)
			validateUmbrelDatabaseBackup(this.umbrelDatabaseBackupPath)
			await Promise.all([
				fse.remove(`${this.umbrelDatabaseBackupPath}-wal`),
				fse.remove(`${this.umbrelDatabaseBackupPath}-shm`),
				fse.remove(`${this.umbrelDatabaseBackupPath}-journal`),
			])
		} catch (error) {
			await fse.remove(this.umbrelDatabaseBackupDirectory).catch(() => {})
			throw error
		}
	}

	async releaseUmbrelDatabaseBackup() {
		await fse.remove(this.umbrelDatabaseBackupDirectory)
	}

	async promoteUmbrelDatabaseBackup(dataDirectory: string) {
		const backupDirectory = nodePath.join(dataDirectory, UMBREL_DATABASE_BACKUP_DIRECTORY)
		const backupPath = nodePath.join(backupDirectory, UMBREL_DATABASE_BACKUP_FILENAME)
		if (!(await fse.pathExists(backupPath))) return false

		validateUmbrelDatabaseBackup(backupPath)
		await Promise.all([
			fse.remove(`${backupPath}-wal`),
			fse.remove(`${backupPath}-shm`),
			fse.remove(`${backupPath}-journal`),
		])

		const databasePath = nodePath.join(dataDirectory, UMBREL_DATABASE_BACKUP_FILENAME)
		await Promise.all([
			fse.remove(`${databasePath}-wal`),
			fse.remove(`${databasePath}-shm`),
			fse.remove(`${databasePath}-journal`),
		])
		await fse.move(backupPath, databasePath, {overwrite: true})
		await fse.remove(backupDirectory)
		return true
	}

	// Serialize backups because they share VM and database snapshot staging state.
	async backup(repositoryId: string) {
		return this.backupQueue.add(() => this.#backup(repositoryId))
	}

	// Backup the umbrel data directory to a repository
	async #backup(repositoryId: string) {
		const repository = await this.getRepository(repositoryId)
		this.logger.log(`Backing up to ${repository.path}`)

		// Kopia runs automatic maintenance after a write command succeeds, and since
		// Kopia 0.22 a maintenance failure (e.g. clock skew with a NAS) fails the
		// command too. The command itself already succeeded, so log the failure and
		// carry on instead of skipping or failing the backup. Kopia reports it on its
		// own line, so a failed snapshot that only mentions it (e.g. in a file name)
		// still fails.
		const ignoreMaintenanceFailure = (error: unknown) => {
			if (!/^running auto-maintenance: /m.test((error as ExecaError)?.stderr ?? '')) throw error
			this.logger.error(`Automatic maintenance failed for ${repository.path}`, error)
		}

		// Ensure policy is enforced
		this.logger.log(`Ensuring policy is enforced`)
		await this.repository(repository.id, [
			'policy',
			'set',
			'--global',
			// Retention policy
			'--keep-latest=10',
			'--keep-hourly=24',
			'--keep-daily=7',
			'--keep-weekly=4',
			'--keep-monthly=12',
			'--keep-annual=0',
			// Compression
			'--compression=zstd-fastest',
			// Never cross fs boundaries
			'--one-file-system=true',
			// Throttle CPU usage
			'--max-parallel-file-reads=1',
		]).catch(ignoreMaintenanceFailure)
		this.logger.log(`Retention policy enforced`)

		// Ensure we own repository maintenance
		// Expired snapshots only free up space when kopia runs maintenance, and kopia only runs it
		// automatically when the connecting user@host matches the repository's maintenance owner.
		// Repositories created without the hostname override were stamped with the device's real
		// hostname, so on devices not called 'umbrel' maintenance never ran and the repository grew
		// until the destination filled up. Take ownership so maintenance runs on future backups.
		const maintenanceInfo = await this.repository(repository.id, ['maintenance', 'info', '--json'])
		const {owner} = JSON.parse(maintenanceInfo.stdout) as {owner: string}
		const expectedOwner = `${os.userInfo().username}@umbrel`
		if (owner !== expectedOwner) {
			this.logger.log(`Taking over repository maintenance from ${owner}`)
			await this.repository(repository.id, ['maintenance', 'set', '--owner=me'])
		}

		// Ensure we have the latest ignore file before backing up
		this.logger.verbose(`Ensuring ignore file is up to date`)
		await this.createIgnoreFile()

		// Free up room on the backup location before anything is staged, so a
		// destination that is nearly full does not fail the backup after pausing
		// every machine for nothing.
		const spaceStatus = await this.ensureFreeSpace(repository.id).catch((error) => {
			// A destination whose free space cannot be read is left alone: better a
			// backup that fails than history deleted on numbers we do not trust.
			this.logger.error(`Error checking free space for ${repository.path}`, error)
			return 'ok' as const
		})
		if (spaceStatus === 'insufficient') {
			throw new Error('[not-enough-space] Even the most recent backup does not fit on the backup location')
		}

		// Initialize progress tracking
		const backupProgress: BackupProgress = {repositoryId, percent: 0}
		this.backupsInProgress.push(backupProgress)
		this.#umbreld.eventBus.emit('backups:backup-progress', this.backupsInProgress)

		try {
			let failure: unknown
			let machinesPrepared = false
			let umbrelDatabasePrepared = false
			try {
				// Materialize a standalone SQLite snapshot before Kopia scans the live
				// data directory. The live database and WAL files are ignored below.
				await this.prepareUmbrelDatabaseBackup()
				umbrelDatabasePrepared = true
				// Running VMs continuously mutate large disk, firmware, and TPM files.
				// Pivot their writes into external overlays so Kopia sees a coherent,
				// restorable machine directory while guests continue running.
				await this.#umbreld.machines.prepareBackup()
				machinesPrepared = true
				// Create the snapshot
				// TODO: Attempt recovering from device out of space errors by deleting old snapshots
				this.logger.log(`Creating snapshot`)
				// Kopia only prints progress to a terminal unless --progress is passed
				await this.repository(repository.id, ['snapshot', 'create', '--progress', this.#umbreld.dataDirectory], {
					readablePaths: [this.#umbreld.dataDirectory],
					onOutput: (output) => {
						// Pluck progress in brackets from output like:
						// '/ 1 hashing, 216 hashed (1.6 GB), 21121 cached (5.4 GB), uploaded 1.4 GB, estimated 7.6 GB (91.6%) 0s left'
						const match = output.match(/estimated.*\((\d+(?:\.\d+)?)%\).*left/)
						if (!match) return

						// Update progress
						backupProgress.percent = Number(match[1])
						this.#umbreld.eventBus.emit('backups:backup-progress', this.backupsInProgress)
					},
				}).catch(ignoreMaintenanceFailure)
			} catch (error) {
				failure = error
			}

			if (machinesPrepared) {
				try {
					await this.#umbreld.machines.releaseBackup()
				} catch (error) {
					failure = failure ? new AggregateError([failure, error], '[backup-machine-snapshot-release-failed]') : error
				}
			}
			if (umbrelDatabasePrepared) {
				try {
					await this.releaseUmbrelDatabaseBackup()
				} catch (error) {
					failure = failure ? new AggregateError([failure, error], '[backup-database-snapshot-release-failed]') : error
				}
			}
			if (failure) throw failure

			// Clear any backup failure notifications if we get a successful backup
			await this.#umbreld.notifications.clear(`backups-failing:${repository.id}`).catch(() => {})

			this.logger.log(`Backed up ${repository.path}`)

			// Save last backed up date
			await this.#umbreld.store.getWriteLock(async ({set}) => {
				const repositories = await this.getRepositories()
				repositories.find((repository) => repository.id === repositoryId)!.lastBackup = Date.now()
				await set('backups.repositories', repositories)
			})

			// Check the size of the repository
			const size = await this.getRepositorySize(repository.id)
			this.logger.log(
				`${repository.path} size after backup: Used ${prettyBytes(size.used)} of ${prettyBytes(size.capacity)}`,
			)

			return true
		} finally {
			// Remove progress tracking
			this.backupsInProgress = this.backupsInProgress.filter((progress) => progress !== backupProgress)
			this.#umbreld.eventBus.emit('backups:backup-progress', this.backupsInProgress)
		}
	}

	// Get ignored paths
	async getIgnoredPaths() {
		return (await this.#umbreld.store.get('backups.ignore')) || []
	}

	// Set ignored paths
	async addIgnoredPath(path: string) {
		path = nodePath.resolve(path)
		const isHomePath = path === '/Home' || path.startsWith('/Home/')
		if (!isHomePath) throw new Error(`Path to exclude must be in /Home`)

		await this.#umbreld.store.getWriteLock(async ({set}) => {
			let ignore = await this.getIgnoredPaths()
			ignore = Array.from(new Set([...ignore, path]))
			await set('backups.ignore', ignore)
		})
		return true
	}

	// Remove ignored path
	async removeIgnoredPath(path: string) {
		path = nodePath.resolve(path)
		const isHomePath = path === '/Home' || path.startsWith('/Home/')
		if (!isHomePath) throw new Error(`Path to exclude must be in /Home`)

		await this.#umbreld.store.getWriteLock(async ({set}) => {
			let ignore = await this.getIgnoredPaths()
			ignore = ignore.filter((p) => p !== path)
			await set('backups.ignore', ignore)
		})
		return true
	}

	// Create ignore file for kopia
	async createIgnoreFile() {
		const ignoreFilePath = nodePath.join(this.#umbreld.dataDirectory, '.kopiaignore')
		let ignoreFileContents = []

		// Ignore non critical directories that can be rebuilt and cause a lot of churn
		ignoreFileContents.push('app-stores')
		ignoreFileContents.push(this.#umbreld.files.thumbnails.thumbnailDirectory)
		ignoreFileContents.push('file-index')
		ignoreFileContents.push('embeddings')
		ignoreFileContents.push('models')

		// Ignore kopia's own cache and logs otherwise backups include the backup cache
		ignoreFileContents.push('kopia')

		// Ignore temporary migration directory
		ignoreFileContents.push('.temporary-migration')
		// App data-root moves copy into a sibling staging directory before an
		// atomic rename. Never snapshot that incomplete copy.
		ignoreFileContents.push('app-data/*/.data-moving-*')

		// SQLite's database, WAL, and shared-memory files cannot be copied
		// independently while writes and checkpoints continue. Back up only the
		// standalone snapshot materialized in UMBREL_DATABASE_BACKUP_DIRECTORY.
		ignoreFileContents.push('umbrel.db')
		ignoreFileContents.push('umbrel.db-wal')
		ignoreFileContents.push('umbrel.db-shm')
		ignoreFileContents.push('umbrel.db-journal')

		// Downloaded source images are re-derivable caches; every created VM is
		// flattened into its own canonical disk. Machine operation journals and
		// live backup overlays must never enter a snapshot. Generated install media
		// can contain password hashes or user-supplied Windows product keys and is
		// deliberately excluded as non-authoritative, install-time secret material.
		ignoreFileContents.push('machine-images')
		ignoreFileContents.push('machines/*/operations')
		ignoreFileContents.push('machines/*/media')

		// Local HTTPS certificates are per-device and regenerated after restore.
		ignoreFileContents.push('lan-ingress')

		// Ignore backup mount points
		ignoreFileContents.push(this.internalMountPath)
		ignoreFileContents.push(this.backupRoot)

		// Add all user specified ignored paths
		const alwaysIgnoredPaths = ['/External', '/Network']
		const userIgnoredPaths = await this.getIgnoredPaths().catch(() => [])
		;[...alwaysIgnoredPaths, ...userIgnoredPaths].forEach((path) => {
			try {
				const systemPath = this.#umbreld.files.virtualToSystemPathUnsafe(path)
				ignoreFileContents.push(systemPath)
			} catch (error) {
				this.logger.error(`Failed to get system path for ignored path ${path}`, error)
			}
		})

		// Loop over apps
		await Promise.all(
			this.#umbreld.apps.instances.map(async (app) => {
				// Ignore entire data dir of user specified apps to ignore
				const isIgnored = await app.isBackupIgnored().catch((error) => {
					// If some app is in a broken state don't kill the whole backup
					this.logger.error(`Failed to get backup ignored status for ${app.id}`, error)
					return false
				})
				if (isIgnored) {
					ignoreFileContents.push(app.dataDirectory)
				}

				// Ignore paths that apps have signaled should be ignored
				const backupIgnore = await app.getBackupIgnoredFilePaths().catch((error) => {
					// If some app is in a broken state don't kill the whole backup
					this.logger.error(`Failed to get backup ignored file paths for ${app.id}`, error)
					return []
				})
				ignoreFileContents.push(...backupIgnore)
			}),
		)

		// Map all paths to absolute backup root paths
		// We make them absolute from the root like `/app-stores` instead of `app-stores` because
		// the relative would match any file or directory called `app-stores` but prepending with `/`
		// ensure it ony matches the exact path we want to ignore. Also if we use absolute system paths
		// we won't get match because kopia is assuming `/` is the backup root not the system root.
		ignoreFileContents = ignoreFileContents.map((path) => {
			// If it's an absolute system path, convert it to a relative data directory path
			if (path.startsWith(this.#umbreld.dataDirectory)) path = nodePath.relative(this.#umbreld.dataDirectory, path)
			// All paths should now be relative to the data directory which is the backup root,
			// prepend a `/` to make these absolute paths from from the backup root from kopia's perspective
			if (!path.startsWith('/')) path = `/${path}`
			return path
		})

		// Write the file atomically
		const temporaryIgnoreFilePath = `${ignoreFilePath}.${randomToken(32)}`
		await fse.writeFile(temporaryIgnoreFilePath, ignoreFileContents.join('\n'))
		await fse.move(temporaryIgnoreFilePath, ignoreFilePath, {overwrite: true})
	}

	// List backups
	async listBackups(repositoryId: string) {
		const repository = await this.getRepository(repositoryId)
		this.logger.log(`Listing backups for ${repository.path}`)

		// Snapshot output is oldest first, with kopia's own ids
		const snapshotsParsed = await this.listSnapshots(repository.id)

		// Create typed backup object from snapshot output with composite IDs
		const backups: Backup[] = []
		for (const snapshot of snapshotsParsed) {
			backups.push({
				id: `${repositoryId}:${snapshot.id}`,
				time: new Date(snapshot.startTime).getTime(),
				size: Number(snapshot.stats?.totalSize ?? 0),
			})
		}

		return backups
	}

	// List all backups
	async listAllBackups() {
		const repositories = await this.getRepositories()
		const backups: Backup[] = []
		await Promise.all(
			repositories.map(async (repository) => {
				const repositoryBackups = await this.listBackups(repository.id).catch((error) => {
					// If we can't list backups for a repository don't kill the whole backup list
					this.logger.error(`Failed to list backups for ${repository.id}`, error)
					return []
				})
				backups.push(...repositoryBackups)
			}),
		)

		// Sort by time ascending
		return backups.sort((a, b) => a.time - b.time)
	}

	// Parse a backup id into its repository id and snapshot id
	parseBackupId(backupId: string) {
		const [repositoryId, snapshotId] = backupId.split(':')
		return {repositoryId, snapshotId}
	}

	// Get a specific backup by id
	async getBackup(backupId: string) {
		const {repositoryId} = this.parseBackupId(backupId)
		const backups = await this.listBackups(repositoryId)
		const backup = backups.find((backup) => backup.id === backupId)
		if (!backup) throw new Error(`[not-found] Backup ${backupId} not found`)
		return backup
	}

	// List the files in a backup
	// Note: you can append a path to a backup id to traverse the fs
	async listBackupFiles(backupId: string, path = '/') {
		const {repositoryId, snapshotId} = this.parseBackupId(backupId)
		const ls = await this.repository(repositoryId, ['ls', `${snapshotId}${path}`])
		return ls.stdout.split('\n')
	}

	// Mount backup
	async mountBackup(backupId: string) {
		const {repositoryId, snapshotId} = this.parseBackupId(backupId)

		// Get the backup time for directory naming
		const backup = await this.getBackup(backupId)
		if (!backup) throw new Error(`Backup ${backupId} not found`)

		this.logger.log(`Mounting backup ${backupId}`)

		this.logger.verbose(`Setting up internal mount`)
		const directoryName = new Date(backup.time).toISOString()
		const internalMountpoint = nodePath.join(this.internalMountPath, directoryName)
		await fse.mkdir(internalMountpoint, {recursive: true})
		let mountProcessExitCode = null
		this.repository(repositoryId, ['mount', snapshotId, internalMountpoint], {bypassQueue: true, sandbox: false})
			.then((process) => (mountProcessExitCode = process.exitCode))
			.catch((error) => {
				this.logger.error(`Failed to mount backup ${backupId}`, error)
				mountProcessExitCode = (error as ExecaError).exitCode
			})

		// Wait for the mount to complete
		const startTime = Date.now()
		const timeout = 10_000 // 10 seconds
		while (true) {
			// Check timeout
			if (Date.now() - startTime > timeout) throw new Error(`Mount timeout after ${timeout}ms`)

			// Check if process has exited
			if (mountProcessExitCode !== null) throw new Error(`Mount exited with code ${mountProcessExitCode}`)

			// Check if mountpoint has contents
			const contents = await fse.readdir(internalMountpoint).catch(() => [])
			if (contents.length > 0) break // Mount complete

			// Wait a bit before checking again
			await setTimeout(100)
		}
		this.logger.verbose(`Internal mount complete`)

		this.logger.verbose(`Setting up virtual filesystem mounts`)
		const backupRoot = nodePath.join(this.backupRoot, directoryName)
		const homeMount = nodePath.join(backupRoot, 'Home')
		const appsMount = nodePath.join(backupRoot, 'Apps')
		await fse.mkdir(homeMount, {recursive: true})
		await fse.mkdir(appsMount, {recursive: true})
		await execa('mount', ['--bind', nodePath.join(internalMountpoint, 'home'), homeMount])
		await execa('mount', ['--bind', nodePath.join(internalMountpoint, 'app-data'), appsMount])
		this.logger.log(`Virtual filesystem mount complete`)

		return directoryName
	}

	// Unmount a backup
	// We use the directory name here because we may not have the full backup object if we're cleaning up
	async unmountBackup(directoryName: string) {
		// The directories below are removed recursively, so only accept a plain
		// directory name that can't resolve to anything outside of them
		if (directoryName === '' || directoryName === '.' || directoryName === '..' || directoryName.includes('/')) {
			throw new Error(`[invalid-directory-name] '${directoryName}'`)
		}

		this.logger.log(`Unmounting backup ${directoryName}`)

		// Unmount virtual filesystem mounts
		const backupRoot = nodePath.join(this.backupRoot, directoryName)
		const homeMount = nodePath.join(backupRoot, 'Home')
		const appsMount = nodePath.join(backupRoot, 'Apps')
		await execa('umount', [homeMount]).catch((error) =>
			this.logger.error(`Failed to unmount ${homeMount}: ${error.message}`),
		)
		await execa('umount', [appsMount]).catch((error) =>
			this.logger.error(`Failed to unmount ${appsMount}: ${error.message}`),
		)
		await fse.remove(backupRoot).catch((error) => this.logger.error(`Failed to remove ${backupRoot}: ${error.message}`))

		// Unmount internal mount
		const internalMountpoint = nodePath.join(this.internalMountPath, directoryName)
		await execa('umount', [internalMountpoint]).catch((error) =>
			this.logger.error(`Failed to unmount ${internalMountpoint}: ${error.message}`),
		)
		await fse
			.remove(internalMountpoint)
			.catch((error) => this.logger.error(`Failed to remove ${internalMountpoint}: ${error.message}`))

		this.logger.log(`Unmounted backup ${directoryName}`)
		return true
	}

	// Check if we have any backups mounted and unmount them
	async unmountAll(): Promise<void> {
		// List current backups mounted in the virtual filesystem
		const backups = await fse.readdir(this.backupRoot).catch(() => [])

		// Unmount each backup
		await Promise.all(
			backups.map((backup) =>
				this.unmountBackup(backup).catch((error) => this.logger.error(`Failed to unmount ${backup}: ${error.message}`)),
			),
		)

		// We should now have no backups mounted but just incase we somehow have an internal backup mounted
		// without a virtual filesystem mount we check for internal mount directories too
		const internalMounts = await fse.readdir(this.internalMountPath).catch(() => [])
		await Promise.all(
			internalMounts.map((internalMount) =>
				this.unmountBackup(internalMount).catch((error) =>
					this.logger.error(`Failed to unmount ${internalMount}: ${error.message}`),
				),
			),
		)
	}
}
