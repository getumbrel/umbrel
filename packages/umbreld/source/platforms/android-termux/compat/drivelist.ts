/**
 * Android DriveList compatibility adapter.
 *
 * Enumerates storage volumes that the Termux process can actually access.
 * It never attempts privileged mount/unmount operations and never reports
 * inaccessible Android volumes as usable devices.
 */
import {constants} from 'node:fs'
import {access, readdir, readFile, statfs} from 'node:fs/promises'
import path from 'node:path'

export interface AndroidDriveMountpoint {
	path: string
	label?: string
}

export interface AndroidDrive {
	device: string
	description: string
	raw: string
	size: number
	blockSize: number
	busType: string
	isCard: boolean
	isRemovable: boolean
	isSystem: boolean
	isVirtual: boolean
	isReadOnly: boolean
	isUSB: boolean
	mountpoints: AndroidDriveMountpoint[]
}

function decodeMountPath(value: string) {
	return value.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\')
}

async function readableDirectory(directory: string) {
	try {
		await access(directory)
		return true
	} catch {
		return false
	}
}

async function getMountedPaths() {
	const mounted = new Set<string>()

	// Android commonly exposes removable volumes under /storage/<volume-id>.
	try {
		for (const entry of await readdir('/storage', {withFileTypes: true})) {
			if (!entry.isDirectory()) continue
			if (entry.name === 'emulated' || entry.name === 'self') continue
			mounted.add(path.join('/storage', entry.name))
		}
	} catch {
		// Storage listing can be restricted by Android's scoped-storage policy.
	}

	// /proc/mounts can expose additional volumes even when /storage listing
	// is incomplete. Only consider Android's public/removable mount roots.
	try {
		const mounts = await readFile('/proc/mounts', 'utf8')
		for (const line of mounts.split('\n')) {
			const fields = line.split(' ')
			if (fields.length < 2) continue
			const mountPath = decodeMountPath(fields[1])
			if (
				(mountPath.startsWith('/storage/') &&
					!mountPath.startsWith('/storage/emulated/') &&
					!mountPath.startsWith('/storage/self/')) ||
				mountPath.startsWith('/mnt/media_rw/')
			) {
				mounted.add(mountPath)
			}
		}
	} catch {
		// /proc/mounts may be filtered on some Android builds.
	}

	return [...mounted].sort()
}

/**
 * Return a drivelist-compatible snapshot for accessible Android volumes.
 * The internal shared-storage path is included as non-removable storage.
 */
export async function list(): Promise<AndroidDrive[]> {
	const results: AndroidDrive[] = []
	const candidates = [
		{mountPath: '/storage/emulated/0', removable: false},
		...(await getMountedPaths()).map((mountPath) => ({
			mountPath,
			removable: true,
		})),
	]
	const seen = new Set<string>()

	for (const candidate of candidates) {
		const mountPath = candidate.mountPath
		if (seen.has(mountPath) || !(await readableDirectory(mountPath))) continue
		seen.add(mountPath)

		try {
			const info = await statfs(mountPath)
			const blockSize = Number(info.bsize)
			const size = Number(info.blocks) * blockSize
			const volumeId = path.basename(mountPath)
			const removable = candidate.removable
			let isReadOnly = false
			try {
				await access(mountPath, constants.W_OK)
			} catch {
				isReadOnly = true
			}
			results.push({
				device: mountPath,
				description: removable ? `Android removable volume ${volumeId}` : 'Android shared internal storage',
				raw: mountPath,
				size,
				blockSize,
				busType: removable ? 'Unknown (Android removable volume)' : 'Virtual',
				isCard: false,
				isRemovable: removable,
				isSystem: !removable,
				isVirtual: !removable,
				isReadOnly,
				// Android does not expose a reliable USB-vs-SD discriminator to
				// ordinary apps. Report removability separately from USB bus type.
				isUSB: false,
				mountpoints: [{path: mountPath}],
			})
		} catch {
			// Skip volumes whose metadata cannot be read by this app.
		}
	}

	return results
}

export default {list}
