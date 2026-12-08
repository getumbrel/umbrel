import {z} from 'zod'

import {router, privateProcedure, publicProcedureWhenNoUserExists, publicProcedure} from '../server/trpc/trpc.ts'
import {getGpuInfo} from './gpu.ts'
import {MIN_TARGET_CELSIUS, MAX_TARGET_CELSIUS} from './cpu-thermostat.ts'

const internalStorage = router({
	// Get internal storage devices (NVMe, HDD, eMMC, etc.)
	getDevices: publicProcedureWhenNoUserExists.query(async ({ctx}) => ctx.umbreld.hardware.internalStorage.getDevices()),
})

const gpu = router({
	// Report the graphics controllers currently available.
	getInfo: privateProcedure.query(async () => getGpuInfo()),
})

const thunderbolt = router({
	// Only the device owner can inspect or change Thunderbolt authorization.
	getDevices: privateProcedure.query(async ({ctx}) => ctx.umbreld.hardware.thunderbolt.getDevices()),
	getPendingDevices: privateProcedure.query(async ({ctx}) => ctx.umbreld.hardware.thunderbolt.getPendingDevices()),
	authorize: privateProcedure
		.input(z.object({id: z.string().uuid()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.thunderbolt.authorize(input.id)),
	revoke: privateProcedure
		.input(z.object({id: z.string().uuid()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.thunderbolt.revoke(input.id)),
})

const raid = router({
	// Check status of initial RAID setup boot process
	checkInitialRaidSetupStatus: publicProcedure.query(async ({ctx}) =>
		ctx.umbreld.hardware.raid.checkInitialRaidSetupStatus(),
	),

	// Check if RAID mount failed during boot
	checkRaidMountFailure: publicProcedure.query(async ({ctx}) => ctx.umbreld.hardware.raid.checkRaidMountFailure()),

	// Get details about why RAID mount failed
	checkRaidMountFailureDevices: publicProcedureWhenNoUserExists.query(async ({ctx}) =>
		ctx.umbreld.hardware.raid.checkRaidMountFailureDevices(),
	),

	// Check whether a previous Umbrel RAID install can be recovered during onboarding
	hasRecoverableInstall: publicProcedureWhenNoUserExists.query(async ({ctx}) =>
		ctx.umbreld.hardware.raid.hasRecoverableInstall(),
	),

	// Recover a previous Umbrel RAID install during onboarding
	recoverExistingInstall: publicProcedureWhenNoUserExists.mutation(async ({ctx}) =>
		ctx.umbreld.hardware.raid.recoverExistingInstall(),
	),

	// Get RAID pool status
	getStatus: privateProcedure.query(async ({ctx}) => ctx.umbreld.hardware.raid.getStatus()),

	// Add a single device to an existing RAID array.
	// Allowed for storage mode and failsafe raidz mode.
	addDevice: privateProcedure
		.input(z.object({deviceId: z.string()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.raid.addDevice(input.deviceId)),

	// Add a mirror pair to an HDD failsafe array.
	// This endpoint only applies when current topology is mirror.
	addMirror: privateProcedure
		.input(z.object({deviceIds: z.tuple([z.string(), z.string()])}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.raid.addMirror(input.deviceIds)),

	// Add accelerator SSDs to an HDD RAID array.
	addAccelerator: privateProcedure
		.input(z.object({deviceIds: z.array(z.string()).min(1).max(2)}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.raid.addAccelerator(input.deviceIds)),

	// Replace a device in an existing RAID array
	replaceDevice: privateProcedure
		.input(z.object({oldDevice: z.string(), newDevice: z.string()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.raid.replaceDevice(input.oldDevice, input.newDevice)),

	// Manually scrub the RAID pool
	scrub: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.raid.scrub()),

	// Transition a single-drive storage array to failsafe (raidz) mode
	// The raidz1 layout, the default, takes one new device. HDD arrays can ask for the raidz2 layout, which also
	// needs secondNewDeviceId.
	// If a single accelerator already exists, acceleratorDeviceId supplies the SSD used to mirror it.
	transitionToFailsafeRaidz: privateProcedure
		.input(
			z.object({
				newDeviceId: z.string(),
				secondNewDeviceId: z.string().optional(),
				failsafeLayout: z.enum(['raidz1', 'raidz2']).optional(),
				acceleratorDeviceId: z.string().optional(),
			}),
		)
		.mutation(async ({ctx, input}) =>
			ctx.umbreld.hardware.raid.transitionToFailsafeRaidz(
				input.secondNewDeviceId ? [input.newDeviceId, input.secondNewDeviceId] : [input.newDeviceId],
				input.acceleratorDeviceId,
				input.failsafeLayout,
			),
		),

	// Transition an HDD storage array to failsafe (mirror) mode
	// Each existing storage device must be paired with a new mirror device.
	// If a single accelerator already exists, acceleratorDeviceId supplies the SSD used to mirror it.
	transitionToFailsafeMirror: privateProcedure
		.input(
			z.object({
				pairs: z.array(z.object({existingDeviceId: z.string(), newDeviceId: z.string()})).min(1),
				acceleratorDeviceId: z.string().optional(),
			}),
		)
		.mutation(async ({ctx, input}) =>
			ctx.umbreld.hardware.raid.transitionToFailsafeMirror(input.pairs, input.acceleratorDeviceId),
		),
})

const umbrelPro = router({
	// Check if running on Umbrel Pro hardware
	isUmbrelPro: privateProcedure.query(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.isUmbrelPro()),

	// TODO: These are exposed in factory builds for hardware testing. Remove when we have a better solution.

	// LED control
	setLedOff: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.setLedOff()),
	setLedStatic: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.setLedStatic()),
	setLedDefault: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.setLedDefault()),
	setLedColor: privateProcedure
		.input(z.object({red: z.number(), green: z.number(), blue: z.number()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.umbrelPro.setLedColor(input)),
	setLedWhite: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.setLedWhite()),
	setLedBlinking: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.setLedBlinking()),
	setLedBreathe: privateProcedure
		.input(z.object({duration: z.number().optional()}).optional())
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.umbrelPro.setLedBreathe(input?.duration)),

	// Fan control
	setFanManagementEnabled: privateProcedure
		.input(z.object({enabled: z.boolean()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.umbrelPro.setFanManagementEnabled(input.enabled)),
	setMinFanSpeed: privateProcedure
		.input(z.object({percent: z.number()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.umbrelPro.setMinFanSpeed(input.percent)),

	// Reset boot flag
	wasBootedViaResetButton: privateProcedure.query(async ({ctx}) =>
		ctx.umbreld.hardware.umbrelPro.wasBootedViaResetButton(),
	),
	clearResetBootFlag: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.umbrelPro.clearResetBootFlag()),
})

const cpuThermostat = router({
	// For debugging, with no setting in the UI: the temperature the CPU is cooled to.
	// null means the thermostat is turned off.
	getTarget: privateProcedure.query(({ctx}) => ctx.umbreld.hardware.cpuThermostat.getTarget()),
	setTarget: privateProcedure
		.input(z.object({celsius: z.number().int().min(MIN_TARGET_CELSIUS).max(MAX_TARGET_CELSIUS).nullable()}))
		.mutation(async ({ctx, input}) => ctx.umbreld.hardware.cpuThermostat.setTarget(input.celsius)),
	// Forget a target that was set and go back to the built-in one
	resetTarget: privateProcedure.mutation(async ({ctx}) => ctx.umbreld.hardware.cpuThermostat.resetTarget()),
})

export default router({
	internalStorage,
	gpu,
	thunderbolt,
	raid,
	umbrelPro,
	cpuThermostat,
})
