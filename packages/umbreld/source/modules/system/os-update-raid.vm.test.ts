// @vm-requires-update-bundle
import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'
import pWaitFor from 'p-wait-for'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {
	downloadReleaseImage,
	rebootAndWaitForUmbreld,
	reboot,
	runUpdateScript,
	serveUpdateBundle,
	waitForCommittedBoot,
} from '../test-utilities/os-update.ts'

// The release devices in the field update from. Its ZFS creates the array this build's ZFS takes over.
const fromVersion = '2.0.0'

describe(`OS update from umbrelOS ${fromVersion} with a RAID array`, () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let bundleServer: Awaited<ReturnType<typeof serveUpdateBundle>>
	let failed = false
	let deviceIds: string[]
	let releasedZfsVersion: string
	let releasedPoolFeatures: Record<string, string>

	const markerName = 'os-update-raid-marker.txt'

	const getZfsVersion = async () => (await umbreld.vm.sshAsRoot('cat /sys/module/zfs/version')).trim()

	// The array's feature flags and whether each is disabled, enabled or active
	const getPoolFeatures = async () => {
		const output = await umbreld.vm.sshAsRoot('zpool get -H -o property,value all')
		const features = output
			.split('\n')
			.filter((line) => line.startsWith('feature@'))
			.map((line) => line.split('\t') as [string, string])
		return Object.fromEntries(features)
	}

	beforeAll(async () => {
		bundleServer = await serveUpdateBundle()
		umbreld = await createTestVm({device: 'umbrel-pro', image: await downloadReleaseImage(fromVersion)})
	})

	afterAll(async () => {
		await umbreld?.cleanup()
		await bundleServer?.close()
	})

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('adds two SSDs and boots the released image', async () => {
		await umbreld.vm.addNvme({slot: 1})
		await umbreld.vm.addNvme({slot: 2})
		await umbreld.vm.powerOn()

		const devices = await umbreld.unauthenticatedClient.hardware.internalStorage.getDevices.query()
		expect(devices).toHaveLength(2)
		deviceIds = devices.map((device) => device.id!)
	})

	test('sets up a FailSafe array with the released ZFS', async () => {
		// Registering with a RAID config triggers a reboot
		await umbreld.signup({raidDevices: deviceIds, raidType: 'failsafe'})
		await pWaitFor(
			async () => {
				try {
					return await umbreld.unauthenticatedClient.hardware.raid.checkInitialRaidSetupStatus.query()
				} catch (error) {
					// Ignore connection errors while the VM is rebooting
					if (error instanceof Error && error.message.includes('fetch failed')) return false
					throw error
				}
			},
			{interval: 2000, timeout: 600_000},
		)
		await umbreld.login()

		const {version} = await umbreld.client.system.version.query()
		expect(version).toBe(fromVersion)

		const status = await umbreld.client.hardware.raid.getStatus.query()
		expect(status.raidType).toBe('failsafe')
		expect(status.status).toBe('ONLINE')

		releasedZfsVersion = await getZfsVersion()
		releasedPoolFeatures = await getPoolFeatures()
		expect(Object.keys(releasedPoolFeatures).length).toBeGreaterThan(0)
	})

	test('creates a marker file', async () => {
		await umbreld.api.post(`files/upload?path=/Home/${markerName}`, {body: 'os update raid marker'})
	})

	test('installs the update and boots the updated system', async () => {
		await runUpdateScript(umbreld, bundleServer.port)
		await rebootAndWaitForUmbreld(umbreld, () => reboot(umbreld))

		const state = await waitForCommittedBoot(umbreld)
		expect(state.activeGroup).toBe('b')
	})

	test("imports the array with this build's ZFS", async () => {
		const status = await umbreld.client.hardware.raid.getStatus.query()
		expect(status.raidType).toBe('failsafe')
		expect(status.status).toBe('ONLINE')
		expect(status.devices!.map((device) => device.id).sort()).toEqual([...deviceIds].sort())

		const homeListing = await umbreld.client.files.list.query({path: '/Home'})
		expect(homeListing.files.map((file) => file.name)).toContain(markerName)
	})

	test('scrubs the array without errors', async () => {
		await umbreld.vm.sshAsRoot('zpool scrub -w "$(zpool list -H -o name)"')
		expect((await umbreld.vm.sshAsRoot('zpool status -x')).trim()).toBe('all pools are healthy')
	})

	// The released system can only import the array again if nothing it doesn't know was turned on
	test('enables no pool features the released ZFS lacks', async () => {
		const features = await getPoolFeatures()
		const enabledByUpdate = Object.entries(features)
			.filter(
				([feature, state]) => state !== 'disabled' && (releasedPoolFeatures[feature] ?? 'disabled') === 'disabled',
			)
			.map(([feature]) => feature)
		expect(enabledByUpdate).toEqual([])
	})

	test('boots the released system again with the array intact', async () => {
		await rebootAndWaitForUmbreld(umbreld, () =>
			umbreld.vm.sshAsRoot('systemd-run --on-active=1 rugix-ctrl system reboot --spare'),
		)

		const {version} = await umbreld.client.system.version.query()
		expect(version).toBe(fromVersion)
		expect(await getZfsVersion()).toBe(releasedZfsVersion)

		const status = await umbreld.client.hardware.raid.getStatus.query()
		expect(status.status).toBe('ONLINE')
		expect((await umbreld.vm.sshAsRoot('zpool status -x')).trim()).toBe('all pools are healthy')

		const homeListing = await umbreld.client.files.list.query({path: '/Home'})
		expect(homeListing.files.map((file) => file.name)).toContain(markerName)
	})
})
