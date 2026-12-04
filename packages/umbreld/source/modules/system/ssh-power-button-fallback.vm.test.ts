import {setTimeout as sleep} from 'node:timers/promises'

import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'
import pWaitFor from 'p-wait-for'

import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {sshAsRootWithPassword, sshIsListening, sshLogin, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'
const defaultPassword = 'umbrel'

const dataDirectory = '/home/umbrel/umbrel'
const yaml = `${dataDirectory}/umbrel.yaml`
const resetFlag = '/run/umbrel-ssh-reset'
const key = createSshKey('satoshi@laptop')

// Restarts SSH a moment after the command that asks for it has returned, so
// that the SSH session asking is not what the restart is waited on
const restartSshShortly = `systemd-run --quiet --on-active=1 sh -c 'systemctl reset-failed ssh.service; systemctl restart ssh.service'`
const powerOffShortly = 'systemd-run --quiet --on-active=1 systemctl poweroff'

// The power button's reset stores what it does in umbrel.yaml. A device whose
// umbrel.yaml can't be read, or can't be written to, is the one most in need of
// a way in, and can't store it. Ten presses still turn SSH on there, with the
// default password and until the next boot.
describe('SSH after the power button reset on a device that cannot store it', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false
	// What umbrel.yaml is while it can't be read or written to
	let checksum: string

	const stopsListening = () => pWaitFor(async () => !(await sshIsListening(umbreld)), {interval: 1000, timeout: 60_000})

	// SSH turned on through the settings is the only way to the files of a VM
	// made without the harness's key
	const turnSshOnWithPasswordLogin = async () => {
		await umbreld.client.system.setSshEnabled.mutate(true)
		await umbreld.client.system.setSshPasswordAuthentication.mutate(true)
	}

	// Logs in once the reset has turned SSH on. Presses that weren't taken as a
	// reset shut the VM down, which is said here in place of waiting for SSH.
	const loginAfterReset = async (logins: Parameters<typeof sshLogin>[1]) => {
		for (let attempt = 0; attempt < 60; attempt++) {
			if (!umbreld.vm.isRunning()) throw new Error('The VM shut down: the presses were not taken as a reset')
			const login = await sshLogin(umbreld, logins).catch(() => undefined)
			if (login?.accepted !== undefined) return login
			await sleep(1000)
		}
		throw new Error('SSH did not come on after the reset')
	}

	const powerOff = async (withPassword: string) => {
		await sshAsRootWithPassword(umbreld, withPassword, powerOffShortly)
		await umbreld.vm.waitForShutdown()
	}

	beforeAll(async () => {
		// Without the harness's own key, so SSH is only ever what the device makes it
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

	describe('with an umbrel.yaml that cannot be read', () => {
		test('SSH does not start', async () => {
			await turnSshOnWithPasswordLogin()
			// A copy to repair the file with later, in which SSH is off
			checksum = await sshAsRootWithPassword(
				umbreld,
				password,
				`
					yq '.settings.ssh.enabled = false | .settings.ssh.passwordAuthentication = false' ${yaml} > ${yaml}.good
					printf '\\n{{ not yaml' >> ${yaml}
					md5sum < ${yaml}
					${restartSshShortly}
				`,
			)
			expect(checksum).toMatch(/^[0-9a-f]{32}\s/)

			await stopsListening()
		})

		test('ten presses turn SSH on with the default password, and leave the file as it is', async () => {
			await umbreld.vm.pressPowerButton({times: 10})

			const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
			expect(login.accepted).toBe(1)
			// The presses were taken as the reset, not as a press to shut down
			expect(umbreld.vm.isRunning()).toBe(true)

			const state = await sshAsRootWithPassword(
				umbreld,
				defaultPassword,
				`test -f ${resetFlag} && echo flag; md5sum < ${yaml}`,
			)
			expect(state).toBe(`flag\n${checksum}`)
		})

		test('SSH stays on when it is restarted, as umbreld does to apply its settings', async () => {
			// A session that is open is left alone by a restart, so this one sees it through
			const state = await sshAsRootWithPassword(
				umbreld,
				defaultPassword,
				'systemctl reset-failed ssh.service; systemctl restart ssh.service; systemctl is-active ssh.service',
			)
			expect(state).toBe('active')

			const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
			expect(login.accepted).toBe(1)
		})

		test('that ends with the boot: SSH stays off through the next one', async () => {
			await powerOff(defaultPassword)
			// umbreld can't read the file either, and doesn't come up to be waited for
			await umbreld.vm.powerOn({waitForUmbreld: false})

			// The console's login prompt comes around when SSH would have started.
			// Nothing answers then, or for a while after.
			for (let check = 0; check < 15; check++) {
				expect(await sshIsListening(umbreld)).toBe(false)
				await sleep(2000)
			}
			expect(umbreld.vm.isRunning()).toBe(true)
		})

		test('ten presses turn SSH on again on a boot umbreld never came up in', async () => {
			await umbreld.vm.pressPowerButton({times: 10})

			const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
			expect(login.accepted).toBe(1)
			expect(umbreld.vm.isRunning()).toBe(true)
		})

		test('the repaired device goes by its settings again, and still has the owner’s password', async () => {
			// What someone who got in this way is there to do
			await sshAsRootWithPassword(umbreld, defaultPassword, `cp ${yaml}.good ${yaml}`)
			await powerOff(defaultPassword)
			await umbreld.vm.powerOn()

			// SSH is off in the repaired file, and the reset is forgotten
			expect(await sshIsListening(umbreld)).toBe(false)
			// The reset could not store its password either, so the owner's is still what logs in
			await umbreld.login()
			expect(await umbreld.client.system.getSshSettings.query()).toStrictEqual({
				enabled: false,
				passwordAuthentication: false,
				authorizedKeys: [],
			})
		})
	})

	describe('with a data directory that cannot be written to', () => {
		test('SSH is off, as the settings in it say', async () => {
			await turnSshOnWithPasswordLogin()
			await umbreld.client.system.addSshKey.mutate({key: key.public})
			// Turns SSH off in the file, then makes the directory read-only, as its
			// filesystem becomes when it has errors
			const output = await sshAsRootWithPassword(
				umbreld,
				password,
				`
					yq --inplace '.settings.ssh.enabled = false | .settings.ssh.passwordAuthentication = false' ${yaml}
					mount --bind ${dataDirectory} ${dataDirectory}
					mount -o remount,ro,bind ${dataDirectory}
					touch ${dataDirectory}/written 2>/dev/null || echo read-only
					md5sum < ${yaml}
					${restartSshShortly}
				`,
			)
			const [readOnly, ...rest] = output.split('\n')
			expect(readOnly).toBe('read-only')
			checksum = rest.join('\n')
			expect(checksum).toMatch(/^[0-9a-f]{32}\s/)

			await stopsListening()
		})

		test('ten presses turn SSH on with the default password, whatever the settings say', async () => {
			await umbreld.vm.pressPowerButton({times: 10})

			// The file still has the owner's password and SSH off
			const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
			expect(login.accepted).toBe(1)
			expect(umbreld.vm.isRunning()).toBe(true)

			const state = await sshAsRootWithPassword(
				umbreld,
				defaultPassword,
				`test -f ${resetFlag} && echo flag; md5sum < ${yaml}`,
			)
			expect(state).toBe(`flag\n${checksum}`)

			// The owner's keys are still in the file, and still get in, as after a
			// reset that can be stored
			expect((await sshLoginWhenListening(umbreld, [{key: key.private}])).accepted).toBe(0)
		})

		test('the next boot goes by the settings again, and the owner’s password was never changed', async () => {
			await powerOff(defaultPassword)
			await umbreld.vm.powerOn()

			expect(await sshIsListening(umbreld)).toBe(false)
			await umbreld.login()
			expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
				enabled: false,
				passwordAuthentication: false,
			})

			// On the umbrel account too: the default one is tried first, and is what
			// would get in if the reset had outlived the boot
			await turnSshOnWithPasswordLogin()
			const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
			expect(login.accepted).toBe(1)
		})
	})

	// The root filesystem keeps its changes on the data disk. One that is full, or
	// read-only as a whole, can't take a password for the umbrel account either,
	// so SSH comes on with the password the account has.
	//
	// Room comes and goes on a full disk, as other things free it and take it.
	// The reset may find enough to store itself and then none for the password,
	// or none at all. Either way SSH comes on, and umbrel.yaml is whole.
	describe('with a data disk that is full', () => {
		// The one the umbrel account has after the reset
		let accountPassword: string
		// The owner and their keys, as umbrel.yaml has them
		const account = `yq '.user.name + " with keys: " + (.settings.ssh.authorizedKeys | length | tostring)' ${yaml}`

		test('ten presses turn SSH on with password login, and leave umbrel.yaml whole', async () => {
			await turnSshOnWithPasswordLogin()
			// SSH off in the file, then the disk full for root too, which the
			// filesystem otherwise keeps some room for
			const output = await sshAsRootWithPassword(
				umbreld,
				password,
				`
					yq --inplace '.settings.ssh.enabled = false | .settings.ssh.passwordAuthentication = false' ${yaml}
					fallocate --length "$(df --output=avail --block-size=1 ${dataDirectory} | tail -n 1)" ${dataDirectory}/filler 2>/dev/null
					dd if=/dev/zero of=${dataDirectory}/filler-rest bs=4k status=none 2>/dev/null
					(echo x > ${dataDirectory}/written && sync ${dataDirectory}/written) 2>/dev/null && echo room || echo full
					md5sum < ${yaml}
					${account}
					${restartSshShortly}
				`,
			)
			const [full, checksumBefore, accountBefore] = output.split('\n')
			expect(full).toBe('full')
			expect(checksumBefore).toMatch(/^[0-9a-f]{32}\s/)
			expect(accountBefore).toMatch(/ with keys: 1$/)
			await stopsListening()

			await umbreld.vm.pressPowerButton({times: 10})

			const login = await loginAfterReset([{password: defaultPassword}, {password}])
			accountPassword = login.accepted === 0 ? defaultPassword : password
			expect(umbreld.vm.isRunning()).toBe(true)

			const state = await sshAsRootWithPassword(
				umbreld,
				accountPassword,
				`
					md5sum < ${yaml}
					${account}
					test -f ${resetFlag} && echo flag
					test -e ${yaml}.power-button && echo left behind
				`,
			)
			const [checksumAfter, accountAfter, ...rest] = state.split('\n')
			// The file is as it was or has the reset in it, with the owner and their keys either way
			expect(accountAfter).toBe(accountBefore)
			expect(rest).not.toContain('left behind')
			// A reset that isn't in the file is held by the flag
			if (checksumAfter === checksumBefore) expect(rest).toContain('flag')
		})

		test('with room again the owner’s account is there, and SSH goes by their settings', async () => {
			await sshAsRootWithPassword(
				umbreld,
				accountPassword,
				`rm ${dataDirectory}/filler ${dataDirectory}/filler-rest ${dataDirectory}/written`,
			)

			// The owner's password, or the default one if the reset got to store itself
			let stored = false
			await pWaitFor(
				async () => {
					for (const [candidate, wasStored] of [
						[password, false],
						[defaultPassword, true],
					] as const) {
						const token = await umbreld.client.user.login.mutate({password: candidate}).catch(() => undefined)
						if (!token) continue
						umbreld.setAuthToken(token)
						stored = wasStored
						return true
					}
					return false
				},
				{interval: 2000, timeout: 120_000},
			)
			if (stored) {
				await umbreld.client.user.changePassword.mutate({oldPassword: defaultPassword, newPassword: password})
			}

			const settings = await umbreld.client.system.getSshSettings.query()
			expect(settings.authorizedKeys.map(({comment}) => comment)).toStrictEqual(['satoshi@laptop'])

			await turnSshOnWithPasswordLogin()
			await pWaitFor(
				async () => (await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])).accepted === 1,
				{interval: 1000, timeout: 60_000},
			)
		})
	})

	describe('with a data disk that has gone read-only', () => {
		// Which start of SSH is running
		let invocation: string

		test('SSH that is on stays on when it is restarted, as umbreld does when it starts', async () => {
			await turnSshOnWithPasswordLogin()
			// Every disk read-only, as the kernel makes one it finds errors on. The
			// session this runs in is left alone by the restart.
			const output = await sshAsRootWithPassword(
				umbreld,
				password,
				`
					md5sum < ${yaml}
					echo u > /proc/sysrq-trigger
					sleep 3
					touch ${dataDirectory}/written 2>/dev/null || echo data read-only
					touch /etc/written 2>/dev/null || echo root read-only
					systemctl reset-failed ssh.service
					systemctl restart ssh.service
					systemctl is-active ssh.service
					systemctl show ssh.service --property=InvocationID --value
				`,
			)
			const lines = output.split('\n')
			checksum = lines[0]
			expect(checksum).toMatch(/^[0-9a-f]{32}\s/)
			expect(lines.slice(1, 4)).toStrictEqual(['data read-only', 'root read-only', 'active'])
			invocation = lines[4]
			expect(invocation).toMatch(/^[0-9a-f]{32}$/)

			const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
			expect(login.accepted).toBe(1)
		})

		test('ten presses leave SSH on with password login, and the password the account has', async () => {
			// A reset is ten presses within ten seconds, so this one waits for those
			// of the full disk to be out of the way
			await sleep(11_000)
			await umbreld.vm.pressPowerButton({times: 10})

			await pWaitFor(
				async () => {
					if (!umbreld.vm.isRunning()) throw new Error('The VM shut down: the presses were not taken as a reset')
					return (await sshAsRootWithPassword(umbreld, password, `test -f ${resetFlag} && echo flag`)) === 'flag'
				},
				{interval: 1000, timeout: 60_000},
			)
			// The restart that follows the flag
			await sleep(5000)

			// The owner's password was set on the account when SSH first started, and
			// the default one can't be stored over it
			const login = await loginAfterReset([{password: defaultPassword}, {password}])
			expect(login.accepted).toBe(1)

			// It is SSH as the reset started it that took the login
			const state = await sshAsRootWithPassword(
				umbreld,
				password,
				`systemctl is-active ssh.service; md5sum < ${yaml}; systemctl show ssh.service --property=InvocationID --value`,
			)
			const [active, file, invocationAfter] = state.split('\n')
			expect([active, file]).toStrictEqual(['active', checksum])
			expect(invocationAfter).toMatch(/^[0-9a-f]{32}$/)
			expect(invocationAfter).not.toBe(invocation)
		})

		test('the next boot goes by the settings again', async () => {
			await powerOff(password)
			await umbreld.vm.powerOn()

			await umbreld.login()
			expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
				enabled: true,
				passwordAuthentication: true,
			})
			const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
			expect(login.accepted).toBe(1)
			expect(await sshAsRootWithPassword(umbreld, password, `test -f ${resetFlag} || echo no flag`)).toBe('no flag')
		})
	})

	describe('once the settings can be stored again', () => {
		// A reset that can't be stored leaves its flag, as above
		const resetThatCannotBeStored = async (ownersPassword: string) => {
			// A reset is ten presses within ten seconds, so this one waits for any
			// before it to be out of the way
			await sleep(11_000)
			const readOnly = await sshAsRootWithPassword(
				umbreld,
				ownersPassword,
				`
					mount --bind ${dataDirectory} ${dataDirectory}
					mount -o remount,ro,bind ${dataDirectory}
					touch ${dataDirectory}/written 2>/dev/null || echo read-only
				`,
			)
			expect(readOnly).toBe('read-only')
			await umbreld.vm.pressPowerButton({times: 10})
			await pWaitFor(
				async () =>
					(await sshLoginWhenListening(umbreld, [{password: ownersPassword}, {password: defaultPassword}])).accepted ===
					1,
				{interval: 1000, timeout: 60_000},
			)
			expect(await sshAsRootWithPassword(umbreld, defaultPassword, `test -f ${resetFlag} && echo flag`)).toBe('flag')
		}
		const flagOrNot = (withPassword: string) =>
			sshAsRootWithPassword(umbreld, withPassword, `test -f ${resetFlag} && echo flag || echo no flag`)

		test('umbreld starting again leaves the reset as it is', async () => {
			await resetThatCannotBeStored(password)
			await sshAsRootWithPassword(
				umbreld,
				defaultPassword,
				`umount --lazy ${dataDirectory}; systemctl restart umbrel.service`,
			)
			await pWaitFor(() => umbreld.unauthenticatedClient.user.exists.query().catch(() => false), {
				interval: 1000,
				timeout: 120_000,
			})
			await umbreld.login()

			// The file has the owner's password in it, which SSH would go by if
			// umbreld applied it on starting
			await sleep(10_000)
			const login = await sshLoginWhenListening(umbreld, [{password}, {password: defaultPassword}])
			expect(login.accepted).toBe(1)
			expect(await flagOrNot(defaultPassword)).toBe('flag')
		})

		test('turning SSH off in the settings turns it off, and ends the reset', async () => {
			await umbreld.client.system.setSshEnabled.mutate(false)
			await stopsListening()

			// SSH goes by the settings from here: the owner's password, not the default one
			await turnSshOnWithPasswordLogin()
			const login = await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password}])
			expect(login.accepted).toBe(1)
			expect(await flagOrNot(password)).toBe('no flag')
		})

		test('a new password ends the reset too', async () => {
			await resetThatCannotBeStored(password)
			await sshAsRootWithPassword(umbreld, defaultPassword, `umount --lazy ${dataDirectory}`)

			const newPassword = 'a new password'
			await umbreld.client.user.changePassword.mutate({oldPassword: password, newPassword})
			await pWaitFor(
				async () =>
					(await sshLoginWhenListening(umbreld, [{password: defaultPassword}, {password: newPassword}])).accepted === 1,
				{interval: 1000, timeout: 60_000},
			)
			expect(await flagOrNot(newPassword)).toBe('no flag')

			await umbreld.client.user.changePassword.mutate({oldPassword: newPassword, newPassword: password})
			await pWaitFor(
				async () => (await sshLoginWhenListening(umbreld, [{password: newPassword}, {password}])).accepted === 1,
				{interval: 1000, timeout: 60_000},
			)
		})

		test('ten presses store them, and SSH no longer goes by the flag', async () => {
			await resetThatCannotBeStored(password)

			// A reset is ten presses within ten seconds, so the next one waits for
			// these to be out of the way
			await sleep(11_000)

			// One that can be stored takes the flag away again
			await sshAsRootWithPassword(umbreld, defaultPassword, `umount --lazy ${dataDirectory}`)
			await umbreld.vm.pressPowerButton({times: 10})
			await pWaitFor(async () => (await flagOrNot(defaultPassword)) === 'no flag', {interval: 1000, timeout: 60_000})

			// It is in the settings, where the owner can see it and turn it off
			await expect(umbreld.unauthenticatedClient.user.login.mutate({password})).rejects.toThrow()
			umbreld.setAuthToken(await umbreld.client.user.login.mutate({password: defaultPassword}))
			expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({
				enabled: true,
				passwordAuthentication: true,
			})
			await umbreld.client.system.setSshEnabled.mutate(false)
			expect(await sshIsListening(umbreld)).toBe(false)
		})
	})
})
