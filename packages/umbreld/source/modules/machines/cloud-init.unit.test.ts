import {describe, expect, test} from 'vitest'
import yaml from 'js-yaml'

import {createHash} from 'node:crypto'

import {
	FIRST_BOOT_SETUP_TIMEOUT_MS,
	WINDOWS_ARM_FIRST_BOOT_SETUP_TIMEOUT_MS,
	builtinMachinesCatalog,
	firstBootSetupTimeoutMs,
	firstBootTokenMatches,
	isFirstBootSetupActive,
	renderCloudInitUserData,
} from './machines.ts'

describe('Machines cloud-init seed', () => {
	test('marks an incomplete first-boot setup delayed after one hour', () => {
		const setup = {startedAt: 1_000, tokenHash: 'a'.repeat(64)}
		expect(isFirstBootSetupActive(setup, 1_000 + FIRST_BOOT_SETUP_TIMEOUT_MS - 1)).toBe(true)
		expect(isFirstBootSetupActive(setup, 1_000 + FIRST_BOOT_SETUP_TIMEOUT_MS)).toBe(false)
		expect(isFirstBootSetupActive(undefined, 1_000)).toBe(false)
	})

	test('does not hide an interactive installer behind the setup overlay', () => {
		expect(isFirstBootSetupActive({startedAt: 1_000, tokenHash: 'a'.repeat(64), manual: true}, 1_000)).toBe(false)
	})

	test('keeps the slow Windows Arm setup overlay active for four hours', () => {
		expect(firstBootSetupTimeoutMs({osId: 'windows-11', arch: 'arm64'})).toBe(WINDOWS_ARM_FIRST_BOOT_SETUP_TIMEOUT_MS)
		expect(firstBootSetupTimeoutMs({osId: 'windows-11', arch: 'amd64'})).toBe(FIRST_BOOT_SETUP_TIMEOUT_MS)
	})

	test('validates a first-boot callback token without accepting malformed input', () => {
		const token = 'ab'.repeat(32)
		const hash = createHash('sha256').update(token).digest('hex')
		expect(firstBootTokenMatches(token, hash)).toBe(true)
		expect(firstBootTokenMatches('cd'.repeat(32), hash)).toBe(false)
		expect(firstBootTokenMatches('not-a-token', hash)).toBe(false)
	})
	test('defines the requested account exactly once with password login enabled', () => {
		const document = renderCloudInitUserData('ubuntu', '$6$test-hash')
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			users: Array<{name: string; passwd: string; lock_passwd: boolean; shell: string; sudo: string; groups?: string[]}>
			ssh_pwauth: boolean
		}

		expect(config.users).toEqual([
			expect.objectContaining({
				name: 'ubuntu',
				passwd: '$6$test-hash',
				lock_passwd: false,
				shell: '/bin/bash',
				sudo: 'ALL=(ALL) NOPASSWD:ALL',
			}),
		])
		expect(config.users[0]).not.toHaveProperty('groups')
		expect(config.ssh_pwauth).toBe(true)
	})

	test('keeps guests on the setup instance after the seed is removed', () => {
		const document = renderCloudInitUserData('alpine', '$6$test-hash', {shell: '/bin/ash', packages: ['sudo']})
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			write_files: Array<{path: string; content: string}>
		}

		expect(config.write_files).toEqual([
			{path: '/etc/cloud/cloud.cfg.d/99-umbrel-machine.cfg', content: 'manual_cache_clean: true\n'},
		])
		expect(yaml.load(config.write_files[0].content)).toEqual({manual_cache_clean: true})
	})

	test('uses Alpine ash and installs sudo', () => {
		const document = renderCloudInitUserData('alpine', '$6$test-hash', {shell: '/bin/ash', packages: ['sudo']})
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			users: Array<{shell: string; sudo: string}>
			packages: string[]
		}

		expect(config.users[0]).toMatchObject({shell: '/bin/ash', sudo: 'ALL=(ALL) NOPASSWD:ALL'})
		expect(config.packages).toEqual(['sudo'])
	})

	// Sudo access comes from the sudoers rule, but polkit only accepts the
	// user's password for desktop admin actions from the distro's admin group
	test('adds the user of every Linux image to its distro admin group', () => {
		const adminGroups: Record<string, string> = {
			ubuntu: 'sudo',
			debian: 'sudo',
			android: 'sudo', // Ubuntu guest
			fedora: 'wheel',
			alpine: 'wheel',
		}
		// Home Assistant OS has no accounts of its own, so no user is added to it
		const images = builtinMachinesCatalog.images.filter(
			({platform, familyId}) => platform === 'linux' && familyId !== 'omarchy' && familyId !== 'home-assistant',
		)

		expect(new Set(images.map(({familyId}) => familyId))).toEqual(new Set(Object.keys(adminGroups)))
		for (const image of images) {
			const document = renderCloudInitUserData('umbrel', '$6$test-hash', image.cloudInit)
			const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
				users: Array<{groups?: string[]; sudo: string}>
			}
			expect(config.users[0], image.id).toMatchObject({
				groups: [adminGroups[image.familyId]],
				sudo: 'ALL=(ALL) NOPASSWD:ALL',
			})
		}
	})

	test('upgrades every package and reboots into it once server setup has reported in', () => {
		const document = renderCloudInitUserData(
			'ubuntu',
			'$6$test-hash',
			{},
			'http://umbrel/api/machines/first-boot/id/token',
		)
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			package_update: boolean
			package_upgrade: boolean
			packages?: string[]
			phone_home: {url: string; post: string[]; tries: number}
			power_state: {mode: string; condition: boolean}
		}

		expect(config.package_update).toBe(true)
		expect(config.package_upgrade).toBe(true)
		expect(config).not.toHaveProperty('packages')
		expect(config.phone_home).toEqual({
			url: 'http://umbrel/api/machines/first-boot/id/token',
			post: ['instance_id'],
			tries: 60,
		})
		expect(config.power_state).toMatchObject({mode: 'reboot', condition: true})
	})

	test('installs the full Ubuntu desktop and reboots into the graphical target when requested', () => {
		const document = renderCloudInitUserData(
			'ubuntu',
			'$6$test-hash',
			{
				packages: ['ubuntu-desktop'],
				graphical: true,
			},
			'http://umbrel/api/machines/first-boot/id/token',
		)
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			package_update: boolean
			packages: string[]
			runcmd: string[][]
			power_state: {mode: string; condition: boolean}
			phone_home: {url: string; post: string[]; tries: number}
		}

		expect(config.package_update).toBe(true)
		expect(config.packages).toEqual(['ubuntu-desktop'])
		expect(config.runcmd).toContainEqual(['systemctl', 'set-default', 'graphical.target'])
		expect(config.power_state).toMatchObject({mode: 'reboot', condition: true})
		expect(config.phone_home).toEqual({
			url: 'http://umbrel/api/machines/first-boot/id/token',
			post: ['instance_id'],
			tries: 60,
		})
	})

	test('runs Fedora Workstation setup before rebooting', () => {
		const document = renderCloudInitUserData('fedora', '$6$test-hash', {
			commands: [
				['dnf', 'install', '-y', '@workstation-product-environment', 'kernel-modules'],
				['systemctl', 'enable', 'gdm.service'],
			],
			graphical: true,
		})
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			runcmd: string[][]
			power_state: {mode: string}
		}

		expect(config.runcmd).toEqual([
			['dnf', 'install', '-y', '@workstation-product-environment', 'kernel-modules'],
			['systemctl', 'enable', 'gdm.service'],
			['systemctl', 'set-default', 'graphical.target'],
		])
		expect(config.power_state.mode).toBe('reboot')
	})

	test('provisions the Android kiosk before rebooting into its graphical session', () => {
		const android = builtinMachinesCatalog.images.find(({id}) => id === 'android-13-amd64')!
		const document = renderCloudInitUserData(
			'umbrel',
			'$6$test-hash',
			android.cloudInit,
			'http://umbrel/api/machines/first-boot/id/token',
		)
		const config = yaml.load(document.replace(/^#cloud-config\n/, '')) as {
			runcmd: string[][]
			power_state: {mode: string}
		}
		const script = config.runcmd[0]?.[2]

		expect(script).toContain('waydroid init -s GAPPS')
		expect(script).toContain('cage -s -- waydroid show-full-ui')
		expect(script).toContain('export WLR_NO_HARDWARE_CURSORS=1')
		expect(script).toContain('ro.hardware.egl=swiftshader')
		// Waydroid only folds [properties] into waydroid_base.prop during init or
		// an upgrade, so every override has to land between init and the offline
		// upgrade, and the upgrade has to precede the session that boots Android.
		const upgrade = script.indexOf('waydroid upgrade -o')
		expect(upgrade).toBeGreaterThan(script.indexOf('waydroid init -s GAPPS'))
		expect(upgrade).toBeGreaterThan(script.indexOf('ro.hardware.gralloc=default'))
		expect(upgrade).toBeGreaterThan(script.indexOf('ro.sf.lcd_density=320'))
		expect(upgrade).toBeLessThan(script.indexOf('systemctl enable greetd.service'))
		// The dock tidy-up ships as a first-boot one-shot that disables itself
		expect(script).toContain("cat > /usr/local/bin/umbrel-waydroid-dock <<'EOF'\n#!/usr/bin/env python3")
		expect(script).toContain('ConditionPathExists=!/var/lib/waydroid/.umbrel-dock')
		expect(script).toContain('systemctl enable greetd.service waydroid-container.service umbrel-waydroid-dock.service')
		expect(script).not.toContain('${')
		expect(script).toContain('vt = 7')
		expect(script).toContain('user = "$android_user"')
		// ARM translation is a bonus for x86 hosts, and a failed attempt must not
		// take the install with it
		expect(script).toContain('translation=libndk')
		expect(script).toContain('translation=libhoudini')
		expect(script).toContain('install "$translation"')
		expect(script).toContain('if [ "$(uname -m)" = x86_64 ]; then')
		expect(script).toMatch(/timeout 900 \/usr\/local\/bin\/umbrel-waydroid-arm-translation \|\|/)
		expect(config.runcmd.at(-1)).toEqual(['systemctl', 'set-default', 'graphical.target'])
		expect(config.power_state.mode).toBe('reboot')
	})
})
