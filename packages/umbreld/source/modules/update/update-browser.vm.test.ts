// @vm-requires-playwright
import pRetry from 'p-retry'
import type {Page} from 'playwright'
import {afterAll, afterEach, beforeAll, beforeEach, describe, expect, test} from 'vitest'

import {createTestVm} from '../test-utilities/create-test-umbreld.ts'
import createVmBrowser from '../test-utilities/create-vm-browser.ts'
import {serveUpdateBundle} from '../test-utilities/os-update.ts'
import {
	createRootKey,
	createSigningKey,
	createSigningKeysList,
	publishRelease,
	redirectToUmbrelApi,
	serveUmbrelApi,
	signingKey,
	trustRootKey,
	type PublishedRelease,
} from '../test-utilities/release-signing.ts'

// Over-the-air updates from the dashboard, end to end on a device: umbreld finds a newer signed release on
// the update server, the dashboard notifies the owner, the notification opens the release's notes, and
// installing it starts the install on the device. The update server is a stand-in on the test host,
// pointing at a release signed under a test root key, and the release server holds the update bundle's
// download open, so the install stays in progress instead of finishing and restarting the device.
describe('Updating umbrelOS from the dashboard', () => {
	let umbreld: Awaited<ReturnType<typeof createTestVm>>
	let api: Awaited<ReturnType<typeof serveUmbrelApi>>
	let releases: Awaited<ReturnType<typeof serveUpdateBundle>>
	let vmBrowser: Awaited<ReturnType<typeof createVmBrowser>> | undefined
	let page: Page
	let release: PublishedRelease
	let failed = false

	const notification = () => page.getByRole('listitem').filter({hasText: `${release.name} update is now available`})
	const releaseNotesDialog = () => page.getByRole('dialog', {name: release.name})

	beforeAll(async () => {
		const rootKey = createRootKey()
		const signer = createSigningKey('alice-mbp-2026')
		const signingKeysList = createSigningKeysList({date: '2026-01-01T00:00:00Z', keys: [signingKey(signer)], rootKey})
		api = await serveUmbrelApi()
		releases = await serveUpdateBundle({holdBundle: true})

		umbreld = await createTestVm({device: 'umbrel-home'})
		await umbreld.vm.powerOn()
		await umbreld.registerAndLogin()
		await redirectToUmbrelApi(umbreld, api)
		await trustRootKey(umbreld, rootKey, signingKeysList)

		// The update server now offers a newer release, signed by an approved signer
		release = await publishRelease({api, releases}, {signers: [signer], signingKeysList})

		vmBrowser = await createVmBrowser({forwardPorts: [{hostPort: umbreld.vm.httpPort, guestPort: 80}]})
		page = await vmBrowser.browser.newPage()
	})

	afterAll(async () => {
		try {
			await vmBrowser?.close()
		} finally {
			// Closing the release server ends the held download, and with it the install, before the VM shuts down
			await releases?.close()
			await umbreld?.cleanup()
			await api?.close()
		}
	})

	afterEach(({task}) => {
		if (task.result?.state === 'fail') failed = true
	})

	beforeEach(({skip}) => {
		if (failed) skip()
	})

	test('notifies the owner of the update after they log in', async () => {
		await page.goto('http://127.0.0.1/login')
		await page.locator('input[type="password"]').fill('moneyprintergobrrr')
		await page.getByRole('button', {name: 'Log in'}).click()
		await page.waitForURL('http://127.0.0.1/')

		await notification().waitFor()
	})

	test("clicking the notification opens the release's notes", async () => {
		await notification().click()

		await releaseNotesDialog().getByText(release.releaseNotes).waitFor()
	})

	test('installing starts the update on the device', async () => {
		await releaseNotesDialog().getByRole('button', {name: 'Install now'}).click()

		// umbreld verified the release and Rugix is downloading its update bundle, which the release server
		// holds open. A failed install leaves its error in the status, which this shows.
		await pRetry(
			async () => {
				expect(await umbreld.client.update.status.query()).toMatchObject({running: true, error: false})
				expect(release.bundleRequested()).toBe(true)
			},
			{retries: 60, minTimeout: 500, maxTimeout: 500},
		)

		// The dashboard follows the update
		await page.getByRole('heading', {name: `Updating to ${release.name}`}).waitFor()
	})
})
