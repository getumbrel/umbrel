// @vm-requires-playwright
import type {Page} from 'playwright'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from 'vitest'

import {createSshKey, createTestVm} from '../test-utilities/create-test-umbreld.ts'
import createVmBrowser from '../test-utilities/create-vm-browser.ts'
import {sshIsListening, sshLoginWhenListening} from './ssh.vm-test-helpers.ts'

// What the harness registers its user with
const password = 'moneyprintergobrrr'

// The SSH settings as the owner changes them, in a real browser, checked
// against what SSH on the device then does.
describe('SSH settings in the dashboard', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let vmBrowser: Awaited<ReturnType<typeof createVmBrowser>> | undefined
	let page: Page
	let failed = false
	const key = createSshKey('satoshi@laptop')

	// The page's one switch, named by the title and description beside it
	const sshAccess = () => page.getByRole('switch', {name: /Connect from another computer/})
	const passwordLogin = () => page.getByRole('switch', {name: 'Password login'})
	const publicKey = () => page.getByRole('textbox', {name: 'Public key'})

	beforeAll(async () => {
		// Without the harness's own key, so SSH is only ever what the settings make it
		umbreld = await createTestVm({device: 'umbrel-home', sshAccess: false})
		await umbreld.vm.powerOn()
		await umbreld.registerAndLogin()

		vmBrowser = await createVmBrowser({forwardPorts: [{hostPort: umbreld.vm.httpPort, guestPort: 80}]})
		page = await vmBrowser.browser.newPage()
	})

	afterAll(async () => {
		try {
			await vmBrowser?.close()
		} finally {
			await umbreld?.cleanup()
		}
	})

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('Advanced settings show SSH as off on a new install', async () => {
		await page.goto('http://127.0.0.1/login')
		await page.locator('input[type="password"]').fill(password)
		await page.getByRole('button', {name: 'Log in'}).click()
		await page.waitForURL('http://127.0.0.1/')

		await page.goto('http://127.0.0.1/settings/advanced')
		const ssh = page.getByRole('button', {name: /Connect from another computer/})
		await ssh.getByText('Off', {exact: true}).waitFor()

		await ssh.click()
		await sshAccess().waitFor()
		expect(await sshAccess().isChecked()).toBe(false)
		expect(await sshIsListening(umbreld)).toBe(false)
	})

	test('turning SSH on starts it, with nothing let in yet', async () => {
		await sshAccess().click()

		// That there is no way to log in yet, in place of the command to log in with
		await page.getByText('No one can log in yet').waitFor()
		expect(await page.getByText('ssh umbrel@umbrel.local').count()).toBe(0)
		expect(await passwordLogin().isChecked()).toBe(false)

		const login = await sshLoginWhenListening(umbreld, [{password}])
		expect(login.accepted).toBeUndefined()
		expect(login.offered).toStrictEqual(['publickey'])
	})

	test('something that is not a public key is refused where it was pasted', async () => {
		await page.getByRole('button', {name: 'Add an SSH key'}).click()
		await publicKey().fill('not a key')
		await page.getByRole('button', {name: 'Add key'}).click()

		await page.getByText("That isn't an SSH public key").waitFor()
		expect((await umbreld.client.system.getSshSettings.query()).authorizedKeys).toStrictEqual([])
	})

	test('an added key is listed and let in', async () => {
		await publicKey().fill(key.public)
		await page.getByRole('button', {name: 'Add key'}).click()

		// Listed by its comment, with its fingerprint, in place of the form it was pasted into
		await page.getByRole('button', {name: 'Remove satoshi@laptop'}).waitFor()
		await publicKey().waitFor({state: 'detached'})
		await page.getByText('satoshi@laptop').waitFor()
		const {authorizedKeys} = await umbreld.client.system.getSshSettings.query()
		expect(authorizedKeys).toHaveLength(1)
		await page.getByText(authorizedKeys[0].fingerprint).waitFor()
		// With a way in, the command to log in with takes its place
		await page.getByText('No one can log in yet').waitFor({state: 'detached'})
		await page.getByText('ssh umbrel@umbrel.local').waitFor()

		const login = await sshLoginWhenListening(umbreld, [{password}, {key: key.private}])
		expect(login.accepted).toBe(1)
	})

	test('password login is marked as less secure, and lets the password in', async () => {
		await page.getByText("It's less secure").waitFor()
		await passwordLogin().click()

		// The key gets in until the password does, so no login is ever turned away
		await expect
			.poll(async () => (await sshLoginWhenListening(umbreld, [{password}, {key: key.private}])).accepted, {
				timeout: 30_000,
			})
			.toBe(0)
		expect(await passwordLogin().isChecked()).toBe(true)
	})

	test('a removed key is no longer let in', async () => {
		await page.getByRole('button', {name: 'Remove satoshi@laptop'}).click()

		await page.getByText('satoshi@laptop').waitFor({state: 'detached'})
		await expect
			.poll(async () => (await sshLoginWhenListening(umbreld, [{key: key.private}, {password}])).accepted, {
				timeout: 30_000,
			})
			.toBe(1)
	})

	test('turning SSH off stops it', async () => {
		await sshAccess().click()

		await expect.poll(() => sshIsListening(umbreld), {timeout: 30_000}).toBe(false)
		// Everything that came with turning it on goes with it
		await page.getByRole('button', {name: 'Add an SSH key'}).waitFor({state: 'detached'})
		expect(await umbreld.client.system.getSshSettings.query()).toMatchObject({enabled: false})
	})
})
