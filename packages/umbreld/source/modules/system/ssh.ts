import {createHash} from 'node:crypto'
import fs from 'node:fs/promises'

import {$} from 'execa'

import type Umbreld from '../../index.ts'
import {isUmbrelOS} from './system.ts'

// SSH access to the device. The settings live in umbrel.yaml, where the OS's
// umbrel-ssh script reads them (packages/os/overlay/opt/umbrel-ssh/umbrel-ssh)
// to decide whether sshd runs and who it lets in. It runs whenever SSH is
// started, so the settings hold from boot whether or not umbreld comes up, and
// restarting SSH is all it takes to apply a change.

export type SshSettings = {
	enabled: boolean
	passwordAuthentication: boolean
	// Public keys that are let in, each as the one line of a .pub file
	authorizedKeys: string[]
}

// An install registered before SSH had a setting has none stored, and keeps
// what it had: SSH on, logging in with the owner's password. umbrel-ssh reads
// a missing setting the same way.
const settingsBeforeTheSetting: SshSettings = {enabled: true, passwordAuthentication: true, authorizedKeys: []}

// What every newly registered install starts with
export const initialSshSettings: SshSettings = {enabled: false, passwordAuthentication: false, authorizedKeys: []}

// What the stored settings mean
function readSettings(settings?: Partial<SshSettings>): SshSettings {
	if (!settings) return settingsBeforeTheSetting
	return {
		enabled: settings.enabled === true,
		passwordAuthentication: settings.passwordAuthentication === true,
		// The power button's reset turns SSH on without listing any keys
		authorizedKeys: settings.authorizedKeys ?? [],
	}
}

// A key as it is in a .pub file: its type, the key itself and maybe a comment
function describeKey(key: string) {
	const [type, blob, ...comment] = key.split(' ')
	const fingerprint = createHash('sha256')
		.update(Buffer.from(blob ?? '', 'base64'))
		.digest('base64')
		.replace(/=+$/, '')
	return {fingerprint: `SHA256:${fingerprint}`, type, comment: comment.join(' ')}
}

// Left by the power button's reset when it couldn't store what it resets in
// umbrel.yaml. umbrel-ssh goes by it in place of the settings: SSH on, with
// password login and the default password.
const resetFlag = '/run/umbrel-ssh-reset'

// Has the OS apply the SSH settings and the owner's password as they are in
// umbrel.yaml now. Sessions that are already open carry on, unless SSH is
// off, which ends them.
//
// A change the owner made has been stored, so umbrel.yaml can be gone by
// again, and that ends a reset that couldn't be stored. Applying what a
// restore brought with it, at startup, leaves such a reset as it is: the
// device may have no other way in.
export async function applySshSettings({afterChange = false} = {}) {
	if (!(await isUmbrelOS())) return
	if (afterChange) await fs.rm(resetFlag, {force: true})
	// systemd refuses to start a unit a sixth time in ten seconds, which is
	// there to stop one that keeps failing, not a run of changes to the settings
	await $`systemctl reset-failed ssh.service`
	await $`systemctl restart ssh.service`
}

// What umbrel-ssh goes by in umbrel.yaml, to tell whether it has changed
export async function readWhatSshGoesBy(umbreld: Umbreld) {
	const {user, settings} = await umbreld.store.get()
	return JSON.stringify([user?.hashedPassword, settings?.ssh])
}

export async function getSshSettings(umbreld: Umbreld) {
	const {enabled, passwordAuthentication, authorizedKeys} = readSettings(await umbreld.store.get('settings.ssh'))
	return {enabled, passwordAuthentication, authorizedKeys: authorizedKeys.map(describeKey)}
}

// Stores changed settings, then has the OS apply them. If that fails SSH is
// left off and the settings stay as asked for, to be applied the next time
// SSH is started.
async function changeSettings(umbreld: Umbreld, change: (settings: SshSettings) => SshSettings) {
	await umbreld.store.update((store) => {
		store.settings.ssh = change(readSettings(store.settings.ssh))
	})
	await applySshSettings({afterChange: true})
	return true
}

export async function setSshEnabled(umbreld: Umbreld, enabled: boolean) {
	return changeSettings(umbreld, (settings) => ({...settings, enabled}))
}

export async function setSshPasswordAuthentication(umbreld: Umbreld, passwordAuthentication: boolean) {
	return changeSettings(umbreld, (settings) => ({...settings, passwordAuthentication}))
}

export async function addSshKey(umbreld: Umbreld, key: string) {
	key = key.trim()

	// sshd would also take options in front of the type and more keys on further
	// lines. A key added here is the one line of a .pub file and nothing else.
	if (!/^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}( [^\r\n]*)?$/.test(key)) {
		throw new Error('[invalid-ssh-key] Not an SSH public key')
	}
	// ssh-keygen reads keys the way sshd does
	await $({input: key})`ssh-keygen -l -f -`.catch(() => {
		throw new Error('[invalid-ssh-key] Not an SSH public key')
	})

	const {fingerprint} = describeKey(key)
	return changeSettings(umbreld, (settings) => {
		if (settings.authorizedKeys.some((existing) => describeKey(existing).fingerprint === fingerprint)) {
			throw new Error('[ssh-key-exists] This SSH key has already been added')
		}
		return {...settings, authorizedKeys: [...settings.authorizedKeys, key]}
	})
}

export async function removeSshKey(umbreld: Umbreld, fingerprint: string) {
	return changeSettings(umbreld, (settings) => ({
		...settings,
		authorizedKeys: settings.authorizedKeys.filter((key) => describeKey(key).fingerprint !== fingerprint),
	}))
}
