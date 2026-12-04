import {setTimeout as sleep} from 'node:timers/promises'

import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'
import pWaitFor from 'p-wait-for'

import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {sshAsRootWithPassword, sshIsListening, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'
const defaultPassword = 'umbrel'

// Pressing the power button ten times in quick succession resets the owner's
// password to "umbrel". It also turns SSH on with password login, so a device
// whose web UI can't be reached can still be got into by someone standing at it.
describe('SSH after the power button reset', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false
	const key = createSshKey('satoshi@laptop')

	// A reset is ten presses within ten seconds, so presses that are to count
	// by themselves wait for the ones before them to be out of the way
	const earlierPressesAreForgotten = () => sleep(11_000)

	// A changed password is applied a moment after the RPC returns, so SSH can
	// still be on its way down when turning it off has returned
	const sshIsOff = () => pWaitFor(async () => !(await sshIsListening(umbreld)), {interval: 1000, timeout: 60_000})

	// The owner logs in with the default password after a reset, and sets their
	// own again, which SSH takes a moment after
	const ownerSetsTheirPasswordAgain = async () => {
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
		await umbreld.client.user.changePassword.mutate({oldPassword: defaultPassword, newPassword: password})
		await pWaitFor(
			async () => (await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])).accepted === 1,
			{interval: 1000, timeout: 60_000},
		)
	}

	beforeAll(async () => {
		// Without the harness's own key, so SSH is only ever what the settings make it
		umbreld = await createTestVm({device: 'umbrel-home', sshAccess: false})
		await umbreld.vm.powerOn()
	})

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('turns SSH on with the default password on a device nobody has registered', async () => {
		expect(await sshIsListening(umbreld)).toBe(false)

		await umbreld.vm.pressPowerButton({times: 10})

		const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}])
		expect(login.accepted).toBe(0)
		// The presses were taken as the reset, not as a press to shut down
		expect(umbreld.vm.isRunning()).toBe(true)
		expect(await umbreld.unauthenticatedClient.user.exists.query()).toBe(false)
	})

	test('SSH is still on after a reboot', async () => {
		await umbreld.vm.powerOff()
		await umbreld.vm.powerOn()

		const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}])
		expect(login.accepted).toBe(0)
	})

	test('registering turns SSH off again', async () => {
		await umbreld.registerAndLogin()

		// Registering applies the settings a moment after the RPC returns
		await pWaitFor(async () => !(await sshIsListening(umbreld)), {interval: 2000, timeout: 60_000})
		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: false,
			passwordAuthentication: false,
			authorizedKeys: [],
		})
	})

	test('on a registered device it resets the password and turns SSH on with it', async () => {
		await umbreld.vm.pressPowerButton({times: 10})

		// The owner's password is no longer let in, the default one is
		const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
		expect(login.accepted).toBe(1)
		expect(umbreld.vm.isRunning()).toBe(true)

		// The same goes for the dashboard, where the settings say what happened
		await expect(umbreld.unauthenticatedClient.user.login.mutate({password})).rejects.toThrow()
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: true,
			passwordAuthentication: true,
			authorizedKeys: [],
		})
	})

	test('the reset holds through a reboot', async () => {
		await umbreld.vm.powerOff()
		const firstLogin = sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
		await umbreld.vm.powerOn()

		expect((await firstLogin).accepted).toBe(1)
	})

	test('the owner can change the password and turn SSH off again', async () => {
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
		await umbreld.client.user.changePassword.mutate({oldPassword: defaultPassword, newPassword: password})
		await pWaitFor(
			async () => (await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])).accepted === 1,
			{
				interval: 1000,
				timeout: 60_000,
			},
		)

		await umbreld.client.system.setSshEnabled.mutate(false)
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('a reset keeps the SSH keys, and adds password login to them', async () => {
		await umbreld.client.system.setSshPasswordAuthentication.mutate(false)
		await umbreld.client.system.addSshKey.mutate({key: key.public})
		await umbreld.client.system.setSshEnabled.mutate(true)
		expect((await sshLoginWhenListening(umbreld, [{password}, {key: key.private}])).accepted).toBe(1)

		await earlierPressesAreForgotten()
		await umbreld.vm.pressPowerButton({times: 10})

		// The key gets in until the default password does, so no login is ever turned away
		const logins = [{password}, {password: defaultPassword}, {key: key.private}]
		await pWaitFor(async () => (await sshLoginWhenListening(umbreld, logins)).accepted === 1, {
			interval: 1000,
			timeout: 60_000,
		})
		expect((await sshLoginWhenListening(umbreld, [{password}, {key: key.private}])).accepted).toBe(1)

		umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
		const settings = await umbreld.client.system.getSshSettings.query()
		expect(settings).toMatchObject({enabled: true, passwordAuthentication: true})
		expect(settings.authorizedKeys.map(({comment}) => comment)).toStrictEqual(['satoshi@laptop'])
	})

	test('the device can be reset again in the same boot', async () => {
		await ownerSetsTheirPasswordAgain()
		await umbreld.client.system.setSshEnabled.mutate(false)
		await sshIsOff()

		await earlierPressesAreForgotten()
		await umbreld.vm.pressPowerButton({times: 10})

		const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
		expect(login.accepted).toBe(1)
		expect(umbreld.vm.isRunning()).toBe(true)
	})

	test('presses after the tenth are resets of their own, one at a time, and the settings survive them', async () => {
		await ownerSetsTheirPasswordAgain()
		// What the resets write to the journal: a line when one starts, and one when it is done
		const resetLines = async (withPassword: string) =>
			Number(
				await sshAsRootWithPassword(
					umbreld,
					withPassword,
					`journalctl --boot --identifier umbrel-power-button | grep --count --regexp 'Recovery sequence detected' --regexp 'SSH turned on'`,
				),
			)
		const resetLinesBefore = await resetLines(password)
		await umbreld.client.system.setSshEnabled.mutate(false)
		await sshIsOff()

		await earlierPressesAreForgotten()
		await umbreld.vm.pressPowerButton({times: 14})

		const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
		expect(login.accepted).toBe(1)

		// Each of the last five presses was a reset. They all finish.
		await pWaitFor(async () => (await resetLines(defaultPassword)) === resetLinesBefore + 10, {
			interval: 1000,
			timeout: 60_000,
		})
		expect(umbreld.vm.isRunning()).toBe(true)

		// umbrel.yaml still has what it had, with the reset on top
		umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
		const settings = await umbreld.client.system.getSshSettings.query()
		expect(settings).toMatchObject({enabled: true, passwordAuthentication: true})
		expect(settings.authorizedKeys.map(({comment}) => comment)).toStrictEqual(['satoshi@laptop'])
	})

	test('nine presses are not a reset: the device shuts down, and is as it was', async () => {
		await ownerSetsTheirPasswordAgain()
		await umbreld.client.system.setSshPasswordAuthentication.mutate(false)
		await umbreld.client.system.setSshEnabled.mutate(false)
		await sshIsOff()

		await earlierPressesAreForgotten()
		await umbreld.vm.pressPowerButton({times: 9})
		await umbreld.vm.waitForShutdown()
		await umbreld.vm.powerOn()

		// SSH is still off, and the owner's password is still what logs in
		expect(await sshIsListening(umbreld)).toBe(false)
		await umbreld.login()
		const settings = await umbreld.client.system.getSshSettings.query()
		expect(settings).toMatchObject({enabled: false, passwordAuthentication: false})
		expect(settings.authorizedKeys).toHaveLength(1)

		// On the umbrel account too
		await umbreld.client.system.setSshEnabled.mutate(true)
		await umbreld.client.system.setSshPasswordAuthentication.mutate(true)
		const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
		expect(login.accepted).toBe(1)
	})
})
