/**
 * Android/Termux capability detection for the original Umbreld runtime.
 *
 * This module does not pretend Android provides Linux host services. It exposes
 * explicit capability flags so startup can select safe platform behavior.
 */
import process from 'node:process'

export const isAndroidTermux =
	process.env.UMBREL_ANDROID_TERMUX === '1' ||
	(Boolean(process.env.PREFIX?.includes('com.termux')) && process.env.ANDROID_ROOT !== undefined)

export const androidTermuxCapabilities = Object.freeze({
	originalUmbreldServer: true,
	originalTrpcRouter: true,
	androidNativeProcessSupervisor: true,
	systemd: false,
	hostDbusSystemd: false,
	dockerEngine: false,
	hostReboot: false,
	hostShutdown: false,
	hostNetworkMutation: false,
	hostDiskPartitionMutation: false,
})

export function logAndroidTermuxCapabilities(logger: {log: (...args: any[]) => void}) {
	logger.log('Android/Termux compatibility mode enabled')
	for (const [capability, available] of Object.entries(androidTermuxCapabilities)) {
		logger.log(`  ${capability}: ${available ? 'available' : 'unavailable'}`)
	}
}
