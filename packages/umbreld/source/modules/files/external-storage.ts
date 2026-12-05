import nodePath from 'node:path'
import {setTimeout} from 'node:timers/promises'

import pRetry from 'p-retry'

import fse from 'fs-extra'
import {$} from 'execa'
import PQueue from 'p-queue'

import type Umbreld from '../../index.ts'
import {isAndroidTermux} from '../../platforms/android-termux.ts'
import {isBlockDeviceOnUsbDevice} from '../machines/usb-devices.ts'
import {getSystemDiskNames} from '../system/system-disk.ts'

type BlockDevice = {
	id: string
	name: string
	// Type more values here as we use them like emmc or sdcard
	transport: 'unknown' | 'usb' | 'nvme'
	size: number
	isMounted: boolean
	isFormatting: boolean
	partitions: {
		id: string
		type: string
		filesystemType: string
		size: number
		mountpoints: string[]
		label: string
		filesystemUuid: string
	}[]
}

// Filesystems we auto-mount, named as lsblk reports them. Mounting makes the
// kernel parse whatever is on the drive, so without this a crafted USB drive
// could reach any of the kernel's filesystem drivers, including rarely used
// ones that fuzzers regularly find memory corruption bugs in. Mounts pass the
// type explicitly so mount never falls back to trying other drivers.
export function isAutoMountableFilesystem(filesystemType: string) {
	return ['ext2', 'ext3', 'ext4', 'btrfs', 'xfs', 'vfat', 'exfat', 'ntfs'].includes(filesystemType.toLowerCase())
}

// These filesystems cannot store Linux ownership or permissions, so mounts
// synthesize them. Anything needing real ownership (e.g. an app data root
// whose containers chown their files) cannot live on them.
export function isSyntheticOwnershipFilesystem(filesystemType: string) {
	return ['exfat', 'vfat', 'ntfs', 'ntfs3'].includes(filesystemType.toLowerCase())
}

// App data roots need the Linux ownership, permissions, links, and durability
// semantics that umbrelOS supports and tests on ext4. Other filesystems remain
// available for ordinary Files storage and app folder access.
export function supportsAppDataRootFilesystem(filesystemType: string) {
	return filesystemType.toLowerCase() === 'ext4'
}

export function isEligibleExternalStorageDevice(
	device: Pick<BlockDevice, 'id' | 'transport' | 'size'>,
	systemDiskNames: ReadonlySet<string>,
) {
	return device.transport === 'usb' && device.size > 0 && !systemDiskNames.has(device.id)
}

export function syntheticOwnershipMountOptions(filesystemType: string, userId: number, groupId: number) {
	if (!isSyntheticOwnershipFilesystem(filesystemType)) return undefined
	return `uid=${userId},gid=${groupId},fmask=0007,dmask=0007`
}

// Get block devices
// TODO: This should probably be in a system module once we have a proper one
export async function getBlockDevices() {
	// Android does not expose host block devices to an unprivileged Termux
	// process. Do not invoke Linux lsblk or pretend app-scoped storage is a disk.
	if (isAndroidTermux) return []
	type LsBlkDevice = {
		name: string
		label?: string
		type?: string
		mountpoints?: string[]
		tran?: BlockDevice['transport']
		model?: string
		size?: number
		children?: LsBlkDevice[]
		parttypename?: string
		fstype?: string
		uuid?: string
	}
	const {stdout} = await $`lsblk --output-all --json --bytes`
	const {blockdevices} = JSON.parse(stdout) as {blockdevices: LsBlkDevice[]}

	// Loop over block devices
	const externalStorageDevices: BlockDevice[] = []
	for (const blockDevice of blockdevices) {
		// Skip non-disk block devices
		if (blockDevice.type !== 'disk') continue

		// Create a new external storage device
		const device: BlockDevice = {
			id: blockDevice.name,
			name: blockDevice.model ?? 'Untitled',
			transport: blockDevice.tran ?? 'unknown',
			size: blockDevice.size ?? 0,
			isMounted: false,
			isFormatting: false,
			partitions: [],
		}

		// Create partitions
		for (const partition of blockDevice.children ?? []) {
			// Skip any non-partition block devices
			if (partition.type !== 'part') continue

			// Add the partition to the device
			device.partitions.push({
				id: partition.name,
				type: partition.parttypename ?? 'unknown',
				filesystemType: partition.fstype ?? 'unknown',
				label: partition.label?.trim() ?? 'Untitled',
				filesystemUuid: partition.uuid?.trim() ?? '',
				size: partition.size ?? 0,
				mountpoints: partition.mountpoints?.filter(Boolean) ?? [],
			})
		}

		device.isMounted = device.partitions.some((partition) => partition.mountpoints.length > 0)

		// Add the device to the list
		externalStorageDevices.push(device)
	}

	return externalStorageDevices
}

export default class ExternalStorage {
	#umbreld: Umbreld
	logger: Umbreld['logger']
	#mountQueue = new PQueue({concurrency: 1})
	#removeDeviceChangeListener?: () => void
	formatJobs: Set<string> = new Set()

	constructor(umbreld: Umbreld) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(`files:${name.toLocaleLowerCase()}`)
	}

	async supported() {
		return true
	}

	// Add listener
	async start() {
		// Don't run through start process if we're not enabled
		const isEnabled = await this.supported()
		if (!isEnabled) return

		this.logger.log('Starting external storage')

		// Safely clean up any left over mount points
		await this.#cleanLeftOverMountPoints()

		// Auto mount any external devices
		await this.mountExternalDevices().catch((error) => {
			this.logger.error(`Failed to mount external devices on startup`, error)
		})

		// Attach disk change listener and auto mount any new external devices
		this.#removeDeviceChangeListener = this.#umbreld.eventBus.on('system:disk:change', async () => {
			this.logger.log('Device change detected')
			await this.mountExternalDevices()
		})
	}

	// Remove listener
	async stop() {
		// Don't run through stop process if we're not enabled
		const isEnabled = await this.supported()
		if (!isEnabled) return

		this.logger.log('Stopping external storage')
		this.#removeDeviceChangeListener?.()

		// Unmount all external devices
		const ONE_SECOND = 1000
		await Promise.race([
			setTimeout(ONE_SECOND * 10),
			(async () => {
				this.logger.log('Unmounting all external devices')
				await this.#unmountAllMountedExternalDevices().catch((error) =>
					this.logger.error('Error unmounting external devices', error),
				)
			})(),
		])
	}

	// Mount external disks
	async mountExternalDevices() {
		// Run through single threaded queue so we don't try to mount concurrently
		return this.#mountQueue.add(async () => {
			// A physically removed device can leave its filesystem mounted even after
			// the backing /dev node disappears. Detach it before considering new
			// devices so a reconnect can reclaim the same mount path safely.
			await this.#detachDisconnectedMountPoints()

			// Get external devices
			// Sometimes it takes a while until partition labels and types show up so we wait if we have an
			// unknown partition type. We check type not partition label since partition label sometimes doesn't
			// exist at all due to nothing being set.
			// We stop waiting after 2 seconds just incase everything has loaded but we have some weird partition
			// type that is always unknown.
			// If we don't do this we'll end up mounting all partitions as "Untitled".
			let externalStorageDevices: BlockDevice[] = []
			const metadataDeadline = Date.now() + 2000
			do {
				// Always wait for the scan itself to finish. On slower systems the
				// lsblk/df calls can take longer than the metadata deadline, and
				// timing out the in-flight scan would leave this as an empty list.
				externalStorageDevices = await this.#getExternalDevices()
				const hasMissingData = externalStorageDevices.some((device) =>
					device.partitions.some((partition) => partition.type === 'unknown'),
				)
				if (!hasMissingData || Date.now() >= metadataDeadline) break
				await setTimeout(100)
			} while (true)

			// Loop over external devices
			for (const device of externalStorageDevices) {
				// Skip devices that are currently being formatted
				if (this.formatJobs.has(device.id)) continue

				// Loop over partitions
				for (const partition of device.partitions) {
					// Skip partitions that are already mounted
					if (partition.mountpoints.length > 0) continue

					// Skip EFI partitions since they're just confusing for users
					if (partition.type === 'EFI System') continue

					// Skip partitions without a filesystem we support
					if (!isAutoMountableFilesystem(partition.filesystemType)) {
						this.logger.log(
							`Skipping partition ${device.name} ${partition.label} with unsupported filesystem ${partition.filesystemType}`,
						)
						continue
					}

					// We have a new partition to mount
					this.logger.log(`Mounting new partition ${device.name} ${partition.label}`)
					try {
						// Derive mountpoint
						const externalBaseSystemPath = this.#umbreld.files.getBaseDirectory('/External')
						const sanitisedLabel = partition.label.replace(/[^a-zA-Z0-9 '\_\-]/g, '')
						let systemMountpoint = nodePath.join(externalBaseSystemPath, sanitisedLabel)

						// Clean up a left over mount point dir if it's empty and not mounted.
						// We can't guarantee mount point cleanup on shutdown (e.g. power loss
						// or getting killed mid-unmount) and a stale dir would otherwise mount
						// this partition with a "(2)" suffix, breaking apps with hardcoded
						// paths to the drive.
						const isStaleLeftOverMountPoint =
							(await fse.pathExists(systemMountpoint)) &&
							(await fse.readdir(systemMountpoint)).length === 0 &&
							(await $({reject: false})`mountpoint ${systemMountpoint}`).exitCode !== 0
						if (isStaleLeftOverMountPoint) await fse.remove(systemMountpoint)

						systemMountpoint = await this.#umbreld.files.getUniqueName(systemMountpoint)

						const virtualMountPoint = this.#umbreld.files.systemToVirtualPath(systemMountpoint)
						const releaseClouds = await this.#umbreld.files.cloud.blockExternalStorage([
							{
								filesystemUuid: partition.filesystemUuid || undefined,
								mountPaths: [virtualMountPoint],
							},
						])
						try {
							// Mount partition
							await fse.ensureDir(systemMountpoint)
							await this.#umbreld.files.chownSystemPath(systemMountpoint)
							const {userId, groupId} = this.#umbreld.files.fileOwner
							const mountOptions = syntheticOwnershipMountOptions(partition.filesystemType, userId, groupId)
							await pRetry(
								async () => {
									if (mountOptions) {
										// Files and QEMU share this group. Permission-emulating
										// filesystems cannot chown an individual VM disk later, so
										// grant group write access at mount time instead.
										await $`mount -t ${partition.filesystemType} -o ${mountOptions} /dev/${partition.id} ${systemMountpoint}`
									} else {
										await $`mount -t ${partition.filesystemType} /dev/${partition.id} ${systemMountpoint}`
									}
								},
								{
									retries: 10,
									minTimeout: 500,
									factor: 1,
									onFailedAttempt: (error) => {
										this.logger.log(
											`Mount attempt ${error.attemptNumber} for ${partition.id} failed, ${error.retriesLeft} retries left`,
										)
									},
								},
							)

							// Log on success
							this.logger.log(`Mounted partition ${device.name} ${partition.label} as ${virtualMountPoint}`)
						} finally {
							releaseClouds()
						}
					} catch (error) {
						// Just log the error and continue to the next partition
						this.logger.error(`Failed to mount partition ${device.name} ${partition.label}`, error)

						// Clean up left over mount points
						await this.#cleanLeftOverMountPoints().catch((error) => {
							this.logger.error(`Failed to clean up left over mount points`, error)
						})
					} finally {
						// Broadcast event signalling that the external storage devices have changed
						this.#umbreld.eventBus.emit('files:external-storage:change')
					}
				}
			}
		})
	}

	async #detachDisconnectedMountPoints() {
		const externalBaseSystemPath = this.#umbreld.files.getBaseDirectory('/External')
		for (const mountPoint of await fse.readdir(externalBaseSystemPath)) {
			const systemMountPoint = nodePath.join(externalBaseSystemPath, mountPoint)
			const mount = await $({reject: false})`findmnt --noheadings --output SOURCE --mountpoint ${systemMountPoint}`
			const source = mount.stdout.trim()
			if (mount.exitCode !== 0 || !source.startsWith('/dev/') || (await fse.pathExists(source))) continue

			const virtualMountPoint = this.#umbreld.files.systemToVirtualPath(systemMountPoint)
			const releaseClouds = await this.#umbreld.files.cloud.blockExternalStorage([{mountPaths: [virtualMountPoint]}])

			try {
				this.logger.log(`Detaching disconnected external mount ${virtualMountPoint}`)
				await this.#umbreld.files.samba.applyShares({excludePaths: [virtualMountPoint]})
				await pRetry(() => $`umount ${systemMountPoint}`, {
					retries: 5,
					minTimeout: 500,
					factor: 1,
				})
				await fse.remove(systemMountPoint)
				this.#umbreld.eventBus.emit('files:external-storage:change')
			} catch (error) {
				this.logger.error(`Failed to detach disconnected external mount ${virtualMountPoint}`, error)
			} finally {
				releaseClouds()
			}
		}
	}

	// Unmount partition from external disk
	async unmountExternalDevice(deviceId: string, {remove = true, blockCloud = true} = {}) {
		// We run this through the mount queue so we don't clean up mount
		// points that are in the process of being mounted.
		// This can happen if the user unmounts a device while attaching another.
		return await this.#mountQueue.add(async () => {
			// Get mount points for block device
			const externalBlockDevices = await this.#getExternalDevices()
			const blockDevice = externalBlockDevices.find((device) => device.id === deviceId)
			if (!blockDevice) throw new Error('[invalid-device-id]')
			this.logger.log(`Unmounting device ${deviceId}`)

			// Derive virtual mount paths for this device
			const externalBasePath = this.#umbreld.files.getBaseDirectory('/External')
			const virtualMountPaths = blockDevice.partitions
				.flatMap((partition) => partition.mountpoints)
				.filter((mountpoint) => mountpoint.startsWith(externalBasePath))
				.map((mountpoint) => this.#umbreld.files.systemToVirtualPath(mountpoint))

			// The app block is registered before any async detach work so a data-root
			// move cannot begin after the in-use check and race the unmount.
			const releaseApps = await this.#umbreld.apps.blockStoragePaths(virtualMountPaths)
			let releaseMachines = () => {}
			let releaseClouds = () => {}

			try {
				releaseMachines = await this.#umbreld.machines.blockStoragePaths(virtualMountPaths)
				releaseClouds = blockCloud
					? await this.#umbreld.files.cloud.blockExternalStorage(
							blockDevice.partitions.map((partition) => ({
								filesystemUuid: partition.filesystemUuid || undefined,
								mountPaths: partition.mountpoints
									.filter((mountpoint) => mountpoint.startsWith(externalBasePath))
									.map((mountpoint) => this.#umbreld.files.systemToVirtualPath(mountpoint)),
							})),
						)
					: () => {}
				// Exclude shares on this device from Samba before unmounting (otherwise Samba keeps the directory busy)
				if (virtualMountPaths.length > 0) await this.#umbreld.files.samba.applyShares({excludePaths: virtualMountPaths})

				// Loop over partitions
				let failedUnmounts = false
				for (const partition of blockDevice.partitions) {
					// Skip partitions that aren't mounted
					if (partition.mountpoints.length == 0) continue

					// Unmount device
					// We retry because `smbcontrol close-share` (from applyShares()) is fire-and-forget — it enqueues a
					// message to smbd which then asynchronously drains in-flight I/O before releasing file handles.
					// There's no synchronous wait mechanism in Samba (smbstatus polling is possible but adds fragile
					// JSON parsing for little gain). Retrying umount is simple and also handles non-Samba processes
					// (e.g. indexers) that may hold handles.
					this.logger.log(`Unmounting partition ${partition.id}`)
					await pRetry(() => $`umount --all-targets /dev/${partition.id}`, {
						retries: 5,
						minTimeout: 500,
						factor: 1,
						onFailedAttempt: (error) => {
							this.logger.log(
								`Unmount attempt ${error.attemptNumber} for ${partition.id} failed, ${error.retriesLeft} retries left`,
							)
						},
					}).catch((error) => {
						// Just log the error and continue to next partition
						this.logger.error(`Failed to unmount partition ${partition.id}`, error)
						failedUnmounts = true
					})
				}

				// Clean up any left over mount points
				await this.#cleanLeftOverMountPoints()

				// Keep a device attached if any partition is still mounted. Forcing
				// removal here could turn a recoverable busy mount into data loss.
				if (failedUnmounts) {
					await this.#umbreld.files.samba.applyShares().catch((error) => {
						this.logger.error(`Failed to restore Samba shares after an external device stayed mounted`, error)
					})
					this.#umbreld.eventBus.emit('files:external-storage:change')
					throw new Error('[failed-unmounts]')
				}

				// Remove the block device so we don't auto mount it until it's
				// been removed and re-attached
				if (remove) await fse.writeFile(`/sys/block/${deviceId}/device/delete`, '1')

				// Broadcast event signalling that the external storage devices have changed
				this.#umbreld.eventBus.emit('files:external-storage:change')

				return true
			} finally {
				releaseClouds()
				releaseMachines()
				releaseApps()
			}
		})
	}

	// Format external device
	async formatExternalDevice({
		deviceId,
		filesystem,
		label,
	}: {
		deviceId: string
		filesystem: 'ext4' | 'exfat'
		label: string
	}) {
		if (this.formatJobs.has(deviceId)) throw new Error('[format-job-already-in-progress]')
		this.formatJobs.add(deviceId)
		let releaseClouds = () => {}
		try {
			// Check valid filessytem type
			if (filesystem !== 'ext4' && filesystem !== 'exfat') throw new Error('[invalid-filesystem]')

			// Check label is valid
			const labelSupportedCharacters = /^[A-Za-z0-9-_ ]+$/.test(label)
			const labelSupportedLength = label.length >= 1 && label.length <= 11
			const labelIsValid = labelSupportedCharacters && labelSupportedLength
			if (!labelIsValid) throw new Error('[invalid-label]')

			this.logger.log(`Formatting device ${deviceId} as ${filesystem} with label ${label}`)

			const externalBasePath = this.#umbreld.files.getBaseDirectory('/External')
			// Only ever format an external device, never the system disk, a drive
			// passed through to a machine or anything else the id could point at
			const blockDevice = (await this.#getExternalDevices()).find((device) => device.id === deviceId)
			if (!blockDevice) throw new Error('[invalid-device-id]')

			releaseClouds = await this.#umbreld.files.cloud.blockExternalStorage(
				blockDevice.partitions.map((partition) => ({
					filesystemUuid: partition.filesystemUuid || undefined,
					mountPaths: partition.mountpoints
						.filter((mountpoint) => mountpoint.startsWith(externalBasePath))
						.map((mountpoint) => this.#umbreld.files.systemToVirtualPath(mountpoint)),
				})),
			)

			// If the device is currently mounted, unmount it
			const mountedExternalDevices = await this.getMountedExternalDevices()
			const isDeviceMounted = mountedExternalDevices.some((device) => device.id === deviceId)
			if (isDeviceMounted) await this.unmountExternalDevice(deviceId, {remove: false, blockCloud: false})

			// Clean partition table
			this.logger.log(`Cleaning partition table for device ${deviceId}`)
			await $`sgdisk --zap-all /dev/${deviceId}`

			// Remove all filesystem signatures
			this.logger.log(`Removing all filesystem signatures for device ${deviceId}`)
			await $`wipefs -a /dev/${deviceId}`

			// Create new partition table
			this.logger.log(`Creating new partition table for device ${deviceId}`)
			await $`parted -s /dev/${deviceId} --align optimal mklabel gpt mkpart primary ext4 0% 100%`

			// Wait for changes
			this.logger.log(`Waiting for changes for device ${deviceId}`)
			await $`partprobe /dev/${deviceId}`
			await $`udevadm settle`

			// Create filesystem
			if (filesystem === 'ext4') {
				this.logger.log(`Creating ext4 filesystem for device ${deviceId}`)
				await $`mkfs.ext4 -F -L ${label} /dev/${deviceId}1`
			} else if (filesystem === 'exfat') {
				this.logger.log(`Creating exfat filesystem for device ${deviceId}`)
				await $`mkfs.exfat -n ${label} /dev/${deviceId}1`
			}

			this.logger.log(`Successfully formatted device ${deviceId} as ${filesystem} with label ${label}`)
			return true
		} finally {
			releaseClouds()
			this.formatJobs.delete(deviceId)
		}
	}

	// Get external devices
	async #getExternalDevices() {
		// Get all block devices
		const blockDevices = await getBlockDevices()
		const systemDiskNames = await getSystemDiskNames(this.#umbreld.dataDirectory, {
			// Unit/integration environments may not run on Rugix. On Rugix, where the
			// config mount authoritatively identifies the boot disk, resolution still
			// fails closed so we never auto-mount an unknown USB system disk.
			allowUnresolvedOutsideRugix: true,
		})
		const systemPaths = ['/', '/run/rugix/mounts/config', this.#umbreld.dataDirectory]
		for (const blockDevice of blockDevices) {
			const hasSystemMount = blockDevice.partitions.some((partition) =>
				partition.mountpoints.some((mountpoint) =>
					systemPaths.some((systemPath) => this.#isPathOnMountpoint(systemPath, mountpoint)),
				),
			)
			if (hasSystemMount) systemDiskNames.add(blockDevice.id)
		}

		// A drive passed through to a machine belongs to that machine, even while
		// it's off. Fall back to treating every drive as external storage if the
		// assignments can't be read.
		const reservedUsbDevicePaths = await this.#umbreld.machines.reservedUsbDevicePaths().catch((error) => {
			this.logger.error('Failed reading USB devices assigned to machines', error)
			return []
		})
		const reserved = await Promise.all(
			blockDevices.map((device) => isBlockDeviceOnUsbDevice(device.id, reservedUsbDevicePaths)),
		)

		// Filter out non-USB devices, disks that back the running system, and
		// empty readers or unresponsive enclosures that report no usable capacity.
		// A drive given to a machine just as Files mounted it stays listed by what's
		// mounted, so it can still be ejected for the machine, and nothing more of
		// it is mounted.
		return blockDevices.flatMap((device, index) => {
			if (!isEligibleExternalStorageDevice(device, systemDiskNames)) return []
			if (!reserved[index]) return [device]
			const partitions = device.partitions.filter((partition) => partition.mountpoints.length > 0)
			return partitions.length > 0 ? [{...device, partitions}] : []
		})
	}

	#isPathOnMountpoint(systemPath: string, mountpoint: string) {
		const normalisedSystemPath = nodePath.resolve(systemPath)
		const normalisedMountpoint = nodePath.resolve(mountpoint)

		return (
			normalisedSystemPath === normalisedMountpoint ||
			normalisedSystemPath.startsWith(`${normalisedMountpoint}${nodePath.sep}`)
		)
	}

	// Get external devices but only show mount points that are under /External
	// Also decorate with useful flags like isMounted and isFormatting
	async getExternalDevicesWithVirtualMountPoints() {
		// Get all block devices
		const externalBlockDevices = await this.#getExternalDevices()

		// Loop over devices
		const externalBaseSystemPath = this.#umbreld.files.getBaseDirectory('/External')
		for (const device of externalBlockDevices) {
			// Loop over partitions
			for (const partition of device.partitions) {
				// Format partitions to only contain /External mount points
				partition.mountpoints = partition.mountpoints
					.filter((mountpoint) => mountpoint.startsWith(externalBaseSystemPath))
					.map((mountpoint) => this.#umbreld.files.systemToVirtualPath(mountpoint))
			}

			// Update isMounted flag to only apply to vfs mounts
			device.isMounted = device.partitions.some((partition) => partition.mountpoints.length > 0)

			// Check if we have a formatting job running for this device
			device.isFormatting = this.formatJobs.has(device.id)
		}

		return externalBlockDevices
	}

	// Get all umbreld mounted external devices
	async getMountedExternalDevices() {
		// Get all block devices
		const externalBlockDevices = await this.getExternalDevicesWithVirtualMountPoints()

		// Loop over devices
		for (const device of externalBlockDevices) {
			// Filter out partitions without mount points from device
			device.partitions = device.partitions.filter((partition) => partition.mountpoints.length > 0)
		}

		// Filter out block devices without partitions
		const mountedExternalDevices = externalBlockDevices.filter((device) => device.partitions.length > 0)

		return mountedExternalDevices
	}

	// Unmount all mounted external devices
	async #unmountAllMountedExternalDevices() {
		// Loop over all mounted external devices
		for (const device of await this.getMountedExternalDevices()) {
			// Unmount the device
			// We don't want to remove the device since this isn't a hard eject.
			// We want the device to be detected if we start again.
			await this.unmountExternalDevice(device.id, {remove: false}).catch((error) => {
				// Just log the error and continue to next device
				this.logger.error(`Failed to unmount external device ${device.id}`, error)
			})
		}
	}

	// Clean left over mount points
	async #cleanLeftOverMountPoints() {
		// Loop over all mount points in /External
		const externalBaseSystemPath = this.#umbreld.files.getBaseDirectory('/External')
		const mountPoints = await fse.readdir(externalBaseSystemPath)
		for (const mountPoint of mountPoints) {
			try {
				// Check if any are not currently used and safe to remove
				const mountPointSystemPath = nodePath.join(externalBaseSystemPath, mountPoint)
				const isMountPointEmpty = (await fse.readdir(mountPointSystemPath)).length === 0
				const isMountPointUnmounted = (await $({reject: false})`mountpoint ${mountPointSystemPath}`).exitCode !== 0
				const isSafeToRemove = isMountPointEmpty && isMountPointUnmounted

				// Remove the mount point if it's safe to do so
				if (isSafeToRemove) {
					this.logger.log(`Cleaning up left over mount point ${mountPoint}`)
					await fse.remove(mountPointSystemPath)
				}
			} catch (error) {
				// Just log the error and continue to next mount point
				this.logger.error(`Failed to clean up left over mount point ${mountPoint}`, error)
			}
		}
	}
}
