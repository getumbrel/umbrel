import {setTimeout as sleep} from 'node:timers/promises'

import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'
import pWaitFor from 'p-wait-for'

import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {sshConnection, sshIsListening, sshLogin, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'
const defaultPassword = 'umbrel'

describe('SSH on a new install', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false
	const key = createSshKey('satoshi@laptop')
	const otherKey = createSshKey('someone@else')
	let fingerprint: string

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

	test('SSH is off before anyone has registered', async () => {
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('SSH settings are private', async () => {
		await expect(umbreld.unauthenticatedClient.system.getSshSettings.query()).rejects.toThrow('Invalid token')
		await expect(umbreld.unauthenticatedClient.system.setSshEnabled.mutate(true)).rejects.toThrow('Invalid token')
		await expect(umbreld.unauthenticatedClient.system.setSshPasswordAuthentication.mutate(true)).rejects.toThrow(
			'Invalid token',
		)
		await expect(umbreld.unauthenticatedClient.system.addSshKey.mutate({key: key.public})).rejects.toThrow(
			'Invalid token',
		)
		await expect(umbreld.unauthenticatedClient.system.removeSshKey.mutate({fingerprint: 'x'})).rejects.toThrow(
			'Invalid token',
		)
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('SSH stays off once registered', async () => {
		await umbreld.registerAndLogin()

		expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
			enabled: false,
			passwordAuthentication: false,
			authorizedKeys: [],
		})
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('turning SSH on with no keys lets nothing in', async () => {
		await umbreld.client.system.setSshEnabled.mutate(true)

		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({enabled: true})
		// Neither the owner's password nor the image's default one, and sshd doesn't offer passwords at all
		const login = await sshLogin(umbreld, [{password: defaultPassword}, {password}])
		expect(login.accepted).toBeUndefined()
		expect(login.offered).toStrictEqual(['publickey'])
	})

	test('rejects anything that is not one public key', async () => {
		const invalidKeys = [
			'not a key',
			// A private key pasted by mistake
			key.private,
			// A type that doesn't match the key
			key.public.replace('ssh-ed25519', 'ssh-rsa'),
			// A key cut short
			key.public.split(' ').slice(0, 2).join(' ').slice(0, -20),
			// Two keys
			`${key.public}\n${otherKey.public}`,
			// An authorized_keys line with options in front
			`command="/bin/sh" ${key.public}`,
		]
		for (const invalidKey of invalidKeys) {
			await expect(umbreld.client.system.addSshKey.mutate({key: invalidKey})).rejects.toThrow('[invalid-ssh-key]')
		}
		expect((await umbreld.client.system.getSshSettings.query()).authorizedKeys).toStrictEqual([])
	})

	test('an added key is let in, and only that key', async () => {
		// As pasted from a .pub file, with the newline it ends in
		await umbreld.client.system.addSshKey.mutate({key: `${key.public}\n`})

		const {authorizedKeys} = await umbreld.client.system.getSshSettings.query()
		expect(authorizedKeys).toStrictEqual([
			{
				fingerprint: expect.stringMatching(/^SHA256:[A-Za-z0-9+/]{43}$/),
				type: 'ssh-ed25519',
				comment: 'satoshi@laptop',
			},
		])
		fingerprint = authorizedKeys[0].fingerprint

		const login = await sshLogin(
			umbreld,
			[{password: defaultPassword}, {password}, {key: otherKey.private}, {key: key.private}],
			{command: 'whoami'},
		)
		expect(login.accepted).toBe(3)
		expect(login.offered).toStrictEqual(['publickey'])
		expect(login.output.trim()).toBe('umbrel')
	})

	test('the key is the same one ssh-keygen sees', async () => {
		const {output} = await sshLogin(umbreld, [{key: key.private}], {
			command: 'ssh-keygen -l -f /run/umbrel-ssh/authorized_keys/umbrel',
		})
		expect(output).toContain(fingerprint)
	})

	test('a key cannot be added twice', async () => {
		await expect(umbreld.client.system.addSshKey.mutate({key: key.public})).rejects.toThrow('[ssh-key-exists]')
		// Nor under another name
		await expect(
			umbreld.client.system.addSshKey.mutate({key: key.public.replace('satoshi@laptop', 'renamed')}),
		).rejects.toThrow('[ssh-key-exists]')
		expect((await umbreld.client.system.getSshSettings.query()).authorizedKeys).toHaveLength(1)
	})

	test('the key does not log in as root', async () => {
		const login = await sshLogin(umbreld, [{key: key.private}], {username: 'root'})
		expect(login.accepted).toBeUndefined()
	})

	test('the umbrel account has the owner’s password, for sudo', async () => {
		const sudo = (sudoPassword: string) =>
			`echo '${sudoPassword}' | sudo --stdin --reset-timestamp --prompt '' true && echo allowed || echo refused`

		const withOwnersPassword = await sshLogin(umbreld, [{key: key.private}], {command: sudo(password)})
		expect(withOwnersPassword.output).toContain('allowed')

		const withDefaultPassword = await sshLogin(umbreld, [{key: key.private}], {command: sudo(defaultPassword)})
		expect(withDefaultPassword.output).toContain('refused')
	})

	test('a change leaves open sessions alone, and drops connections that have not logged in', async () => {
		// A session that says so if it gets to its end
		const session = sshLogin(umbreld, [{key: key.private}], {command: 'sleep 20; echo still here'})
		await pWaitFor(
			async () => {
				const {output} = await sshLogin(umbreld, [{key: key.private}], {command: 'pgrep --count --exact sleep'})
				return output.trim() === '1'
			},
			{interval: 1000, timeout: 60_000},
		)
		// A connection that could still log in the way the settings allowed when it was opened
		const connection = await sshConnection(umbreld)

		// Well inside the two minutes sshd gives a connection to log in by itself
		const tooLate = sleep(30_000).then(() => false)

		// Setting what is already set applies the settings again
		await umbreld.client.system.setSshEnabled.mutate(true)

		const droppedByTheChange = await Promise.race([connection.closed.then(() => true), tooLate])
		expect(droppedByTheChange).toBe(true)
		expect((await session).output).toContain('still here')
	})

	test('password login lets the owner’s password in, never the default one', async () => {
		await umbreld.client.system.setSshPasswordAuthentication.mutate(true)

		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
			enabled: true,
			passwordAuthentication: true,
		})
		const login = await sshLogin(umbreld, [{password: defaultPassword}, {password}])
		expect(login.accepted).toBe(1)
		expect(login.offered).toContain('password')
	})

	test('a changed password is the one SSH takes', async () => {
		const newPassword = 'a-new-password'
		await umbreld.client.user.changePassword.mutate({oldPassword: password, newPassword})

		// The change reaches the umbrel account a moment after the RPC returns
		await pWaitFor(
			async () => (await sshLoginWhenListening(umbreld, [{password}, {password: newPassword}])).accepted === 1,
			{
				interval: 1000,
				timeout: 60_000,
			},
		)

		// Back to what the harness logs in with
		await umbreld.client.user.changePassword.mutate({oldPassword: newPassword, newPassword: password})
		await pWaitFor(
			async () => (await sshLoginWhenListening(umbreld, [{password: newPassword}, {password}])).accepted === 1,
			{
				interval: 1000,
				timeout: 60_000,
			},
		)
	})

	test('a removed key is no longer let in', async () => {
		await umbreld.client.system.removeSshKey.mutate({fingerprint})

		expect((await umbreld.client.system.getSshSettings.query()).authorizedKeys).toStrictEqual([])
		const login = await sshLogin(umbreld, [{key: key.private}, {password}])
		expect(login.accepted).toBe(1)
	})

	test('turning password login off leaves only the key', async () => {
		await umbreld.client.system.addSshKey.mutate({key: key.public})
		await umbreld.client.system.setSshPasswordAuthentication.mutate(false)

		const login = await sshLogin(umbreld, [{password}, {key: key.private}])
		expect(login.accepted).toBe(1)
		expect(login.offered).toStrictEqual(['publickey'])
	})

	test('the settings hold from the start of the next boot', async () => {
		await umbreld.vm.powerOff()
		// Log in the moment SSH answers, which is long before umbreld is up
		const firstLogin = sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}, {key: key.private}])
		await umbreld.vm.powerOn()

		const login = await firstLogin
		expect(login.accepted).toBe(2)
		expect(login.offered).toStrictEqual(['publickey'])
		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
			enabled: true,
			passwordAuthentication: false,
			authorizedKeys: [{fingerprint}],
		})
	})

	test('turning SSH off stops it, and ends the sessions that are open', async () => {
		// A session that would outlast the test, and something it left running
		// behind it. The VM ends the connection, cleanly or not.
		const session = sshLogin(umbreld, [{key: key.private}], {
			command: 'nohup sleep 86400 > /dev/null 2>&1 & sleep 86400',
		}).catch(() => undefined)
		await pWaitFor(
			async () => {
				const {output} = await sshLogin(umbreld, [{key: key.private}], {command: 'pgrep --count --exact sleep'})
				return output.trim() === '2'
			},
			{interval: 1000, timeout: 60_000},
		)

		await umbreld.client.system.setSshEnabled.mutate(false)

		expect(await sshIsListening(umbreld)).toBe(false)
		await session

		// Nothing of the session is still running, which takes SSH to see
		await umbreld.client.system.setSshEnabled.mutate(true)
		const {output} = await sshLogin(umbreld, [{key: key.private}], {command: 'pgrep --count --exact sleep'})
		expect(output.trim()).toBe('0')
		await umbreld.client.system.setSshEnabled.mutate(false)
		expect(await sshIsListening(umbreld)).toBe(false)
		// The key is kept for when SSH is turned back on
		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
			enabled: false,
			authorizedKeys: [{fingerprint}],
		})
	})

	test('SSH stays off through a reboot', async () => {
		await umbreld.vm.powerOff()
		await umbreld.vm.powerOn()

		expect(await sshIsListening(umbreld)).toBe(false)
		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({enabled: false})
	})

	test('turning SSH back on lets the kept key in', async () => {
		await umbreld.client.system.setSshEnabled.mutate(true)

		const login = await sshLogin(umbreld, [{key: key.private}])
		expect(login.accepted).toBe(0)
	})
})
