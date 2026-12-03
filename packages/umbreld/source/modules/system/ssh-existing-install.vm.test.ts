import {setTimeout as sleep} from 'node:timers/promises'

import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {sshIsListening, sshLogin, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'
const defaultPassword = 'umbrel'

// An install registered before SSH had a setting has none stored. It had SSH
// on, logging in with the owner's password, and keeps that through the update
// that brings the setting.
describe('SSH on an install registered before SSH had a setting', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false

	beforeAll(async () => {
		// Without the harness's own key, so SSH is only ever what the settings make it
		umbreld = await createTestVm({device: 'umbrel-home', sshAccess: false})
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

	test('takes the SSH setting out of umbrel.yaml, as it is on such an install', async () => {
		// There is no way to an install without the setting other than editing
		// the file, and no way to the file other than SSH
		await umbreld.client.system.setSshEnabled.mutate(true)
		await umbreld.client.system.setSshPasswordAuthentication.mutate(true)
		const yaml = `${umbreld.vm.dataDirectory}/umbrel.yaml`
		const {output} = await sshLogin(umbreld, [{password}], {
			command: `echo '${password}' | sudo --stdin --prompt '' sh -c "yq --inplace 'del(.settings.ssh)' ${yaml} && cat ${yaml}"`,
		})
		expect(output).toContain('hashedPassword')
		expect(output).not.toMatch(/^\s+ssh:/m)
	})

	test('SSH comes up at boot taking the owner’s password, and never the default one', async () => {
		await umbreld.vm.powerOff()
		// Log in the moment SSH answers, which is long before umbreld is up. The
		// default password is tried first, so it is what gets in if there is any
		// time at all in which it would.
		const firstLogin = sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
		await umbreld.vm.powerOn()

		const login = await firstLogin
		expect(login.accepted).toBe(1)
		expect(login.offered).toContain('password')
	})

	test('the settings read as SSH on with password login', async () => {
		await umbreld.login()
		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: true,
			passwordAuthentication: true,
			authorizedKeys: [],
		})
	})

	test('umbreld restarting leaves SSH running as it was, taking only the owner’s password', async () => {
		// Which start of SSH is running
		const invocation = 'systemctl show ssh.service --property=InvocationID --value'
		const {output} = await sshLogin(umbreld, [{password}], {
			command: `${invocation}; echo '${password}' | sudo --stdin --prompt '' systemctl restart umbrel`,
		})
		expect(output.trim()).toMatch(/^[0-9a-f]{32}$/)
		await umbreld.waitForStartup()
		// Long enough for umbreld to have restarted SSH, which it does without waiting
		await sleep(5000)

		const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}], {command: invocation})
		expect(login.accepted).toBe(1)
		expect(login.output.trim()).toBe(output.trim())
	})

	test('changing one setting keeps the rest as they were', async () => {
		await umbreld.login()
		await umbreld.client.system.setSshPasswordAuthentication.mutate(false)

		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: true,
			passwordAuthentication: false,
			authorizedKeys: [],
		})
		const login = await sshLogin(umbreld, [{password}])
		expect(login.accepted).toBeUndefined()
		expect(login.offered).toStrictEqual(['publickey'])
	})

	test('SSH can be turned off like on any other install', async () => {
		await umbreld.client.system.setSshEnabled.mutate(false)
		expect(await sshIsListening(umbreld)).toBe(false)

		await umbreld.vm.powerOff()
		await umbreld.vm.powerOn()
		expect(await sshIsListening(umbreld)).toBe(false)
	})
})
