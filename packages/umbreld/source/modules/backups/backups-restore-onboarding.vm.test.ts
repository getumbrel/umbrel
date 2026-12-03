import pWaitFor from 'p-wait-for'
import {expect, beforeAll, beforeEach, afterAll, afterEach, describe, test} from 'vitest'

import {sshLogin} from '../system/ssh.vm-test-helpers.ts'
import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import {
	bootWithExternalStorage,
	externalPath,
	repositoryPassword,
	restoreBackupAndWait,
	waitForBackupsKopiaReady,
	waitForExternalStorage,
} from './backups.vm-test-helpers.ts'

const sshKey = createSshKey('satoshi@laptop')

describe.sequential('Backup restore during onboarding', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let failed = false

	beforeAll(async () => {
		umbreld = await createTestVm({device: 'umbrel-home'})
		await bootWithExternalStorage(umbreld)
	})

	afterAll(async () => await umbreld?.cleanup())

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('creates a backup that can be restored after a reflash', async () => {
		await umbreld.client.files.createDirectory.mutate({path: '/Home/fresh-restore-marker'})
		// SSH settings for the restore to bring with it: on, with a key and no password login
		await umbreld.client.system.setSshEnabled.mutate(true)
		await umbreld.client.system.addSshKey.mutate({key: sshKey.public})
		const repositoryId = await umbreld.client.backups.createRepository.mutate({
			path: externalPath,
			password: repositoryPassword,
		})
		await expect(umbreld.client.backups.backup.mutate({repositoryId})).resolves.toBe(true)
		await expect(umbreld.client.backups.listBackups.query({repositoryId})).resolves.toHaveLength(1)
	})

	test('connects to an existing repository and restores before a user exists', async () => {
		await umbreld.vm.powerOff()
		await umbreld.vm.reflash()
		await umbreld.vm.powerOn()

		await waitForExternalStorage(umbreld, {authenticated: false})
		await expect(umbreld.unauthenticatedClient.user.exists.query()).resolves.toBe(false)
		await waitForBackupsKopiaReady(umbreld, {authenticated: false})

		await expect(
			umbreld.unauthenticatedClient.backups.connectToExistingRepository.mutate({
				path: externalPath,
				password: 'incorrect-password',
			}),
		).rejects.toThrow('invalid repository password')

		const restoredRepositoryId = await umbreld.unauthenticatedClient.backups.connectToExistingRepository.mutate({
			path: externalPath,
			password: repositoryPassword,
		})
		const backups = await umbreld.unauthenticatedClient.backups.listBackups.query({
			repositoryId: restoredRepositoryId,
		})
		const backup = backups.at(-1)
		expect(backup).toBeDefined()

		await restoreBackupAndWait({umbreld, backupId: backup!.id, authenticated: false})

		await expect(umbreld.unauthenticatedClient.user.exists.query()).resolves.toBe(true)
		// The backup contains the account, not a reusable login session. Restores
		// intentionally revoke all sessions, including the one from before reflash.
		const homeListing = await umbreld.client.files.list.query({path: '/Home'})
		expect(homeListing.files.map((file) => file.name)).toContain('fresh-restore-marker')
		// A real VM restore reboots into a fresh umbreld process, so the
		// in-memory restoreStatus resets after the restored install starts.
		await expect(umbreld.client.backups.restoreStatus.query()).resolves.toMatchObject({
			running: false,
			error: false,
		})

		// The OS started SSH by the settings of the install that was there at
		// boot, which had no owner and no keys. umbreld has since put the
		// restored install in its place and applies what that says: the restored
		// key is let in, and no password is. Without its SSH settings a restored
		// install would read as one from before there were any, and take the
		// owner's password.
		await pWaitFor(
			async () => (await sshLogin(umbreld, [{key: sshKey.private}]).catch(() => undefined))?.accepted === 0,
			{interval: 2000, timeout: 60_000},
		)
		const withPassword = await sshLogin(umbreld, [{password: 'umbrel'}, {password: 'moneyprintergobrrr'}])
		expect(withPassword.accepted).toBeUndefined()
		expect(withPassword.offered).not.toContain('password')
	})
})
