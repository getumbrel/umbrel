import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {sshIsListening, sshLogin, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'
const defaultPassword = 'umbrel'

// The Pi VM always runs under TCG emulation and first boot runs the full rugix
// bootstrap through the emulated SD card, so this needs to be a lot longer
// than the default startup timeout.
const startupTimeout = 2_700_000

// The Pi runs its own image. ssh.vm.test.ts covers the settings in full, this
// checks that they hold on a Pi too.
describe('SSH on a Raspberry Pi', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false
	const key = createSshKey('satoshi@laptop')

	beforeAll(async () => {
		// Without the harness's own key, so SSH is only ever what the settings make it
		umbreld = await createTestVm({device: 'pi', sshAccess: false, startupTimeout})
		await umbreld.vm.powerOn()
	}, startupTimeout + 60_000)

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('SSH is off before and after registering', async () => {
		expect(await sshIsListening(umbreld)).toBe(false)

		await umbreld.registerAndLogin()

		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: false,
			passwordAuthentication: false,
			authorizedKeys: [],
		})
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('an added key is let in, and no password is', async () => {
		await umbreld.client.system.addSshKey.mutate({key: key.public})
		await umbreld.client.system.setSshEnabled.mutate(true)

		const login = await sshLogin(umbreld, [{password: defaultPassword}, {password}, {key: key.private}])
		expect(login.accepted).toBe(2)
		expect(login.offered).toStrictEqual(['publickey'])
	})

	test('password login lets the owner’s password in, never the default one', async () => {
		await umbreld.client.system.setSshPasswordAuthentication.mutate(true)

		const login = await sshLogin(umbreld, [{password: defaultPassword}, {password}])
		expect(login.accepted).toBe(1)
	})

	test(
		'the settings hold from the start of the next boot',
		async () => {
			await umbreld.vm.powerOff()
			// Log in the moment SSH answers, which is long before umbreld is up. The
			// default password is tried first, so it is what gets in if there is any
			// time at all in which it would.
			const firstLogin = sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
			await umbreld.vm.powerOn()

			expect((await firstLogin).accepted).toBe(1)
		},
		startupTimeout + 600_000,
	)
})
