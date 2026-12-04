import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

// An NVMe SSD raises a warning while it is hotter than its temperature threshold and drops it
// again once it cools. smartctl fails the SSD's overall health for any warning, that one
// included, so a hot SSD used to be reported as a failing one.
describe('NVMe SSD over its temperature threshold', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let devicePath: string
	let temperature: number
	let failed = false

	const getSsd = async () => {
		// Umbrel Home has one drive: the NVMe SSD it boots from
		const devices = await umbreld.client.hardware.internalStorage.getDevices.query()
		expect(devices).toHaveLength(1)
		expect(devices[0].transport).toBe('nvme')
		return devices[0]
	}

	// What smartctl itself makes of the SSD. It exits non-zero when the health check fails.
	const getSmartctlHealth = async () =>
		JSON.parse(await umbreld.vm.sshAsRoot(`smartctl --health --json ${devicePath} || true`)).smart_status

	beforeAll(async () => {
		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.registerAndLogin()
	})

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('reports a cool SSD as healthy', async () => {
		const ssd = await getSsd()
		expect(ssd.smartStatus).toBe('healthy')
		expect(ssd.temperature).toBeTypeOf('number')
		devicePath = `/dev/${ssd.device}`
		temperature = ssd.temperature!

		expect(await getSmartctlHealth()).toMatchObject({passed: true, nvme: {value: 0}})
	})

	test('the SSD goes over its temperature threshold', async () => {
		// The emulated SSD can't be heated, so its threshold is moved below its temperature
		// instead (feature 4 is the temperature threshold, in Kelvin). The SSD raises the same
		// warning either way.
		// It's a setting of the whole SSD, so it goes to the controller (/dev/nvme0), not the
		// namespace (/dev/nvme0n1).
		const controllerPath = devicePath.replace(/n\d+$/, '')
		const thresholdInKelvin = temperature + 273 - 10
		await umbreld.vm.sshAsRoot(`nvme set-feature ${controllerPath} --feature-id=4 --value=${thresholdInKelvin}`)

		// smartctl now fails the SSD, and temperature (0x02) is the only warning it has
		expect(await getSmartctlHealth()).toMatchObject({passed: false, nvme: {value: 0x02}})
	})

	test('still reports the hot SSD as healthy, with its temperature', async () => {
		const ssd = await getSsd()
		expect(ssd.smartStatus).toBe('healthy')
		expect(ssd.temperature).toBe(temperature)
	})
})
