import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'

// A virtual machine has no CPU power limit, so the thermostat itself has nothing to do here and
// the unit tests cover it. This covers the calls that read and change its target: who may make
// them, which values they take, and what they say on a device like this one.
describe('CPU thermostat target', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false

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

	test('cannot be read or changed without logging in', async () => {
		// Refused for who is asking, which is a different answer from the one a logged in owner gets below
		await expect(umbreld.unauthenticatedClient.hardware.cpuThermostat.getTarget.query()).rejects.toThrow(
			'Invalid token',
		)
		await expect(umbreld.unauthenticatedClient.hardware.cpuThermostat.setTarget.mutate({celsius: 60})).rejects.toThrow(
			'Invalid token',
		)
		await expect(umbreld.unauthenticatedClient.hardware.cpuThermostat.resetTarget.mutate()).rejects.toThrow(
			'Invalid token',
		)
	})

	test('says so when the device has no power limit to set', async () => {
		await expect(umbreld.client.hardware.cpuThermostat.getTarget.query()).rejects.toThrow(
			'The CPU power limit cannot be set on this device',
		)
		for (const celsius of [70, null]) {
			await expect(umbreld.client.hardware.cpuThermostat.setTarget.mutate({celsius})).rejects.toThrow(
				'The CPU power limit cannot be set on this device',
			)
		}
		await expect(umbreld.client.hardware.cpuThermostat.resetTarget.mutate()).rejects.toThrow(
			'The CPU power limit cannot be set on this device',
		)
	})

	test('refuses a target that is not a whole number of degrees from 40 to 100', async () => {
		for (const celsius of [39, 101, 72.5]) {
			// Refused for the value itself, before the device is looked at
			await expect(umbreld.client.hardware.cpuThermostat.setTarget.mutate({celsius})).rejects.toMatchObject({
				data: {code: 'BAD_REQUEST'},
			})
		}
	})

	test('nothing is kept from calls that were refused', async () => {
		const settings = await umbreld.vm.sshAsRoot('cat /home/umbrel/umbrel/umbrel.yaml')
		expect(settings).not.toContain('cpuThermostat')
	})
})
