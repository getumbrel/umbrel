import {describe, expect, it} from 'vitest'

import {AppRuntimeComponentsSchema, planAppRuntime} from './runtime-components.ts'

describe('AppRuntimeComponentsSchema', () => {
	it('accepts a valid dependency chain', () => {
		expect(
			AppRuntimeComponentsSchema.safeParse([
				{id: 'database', runtime: 'native-termux', entrypoint: './database'},
				{id: 'web', runtime: 'native-termux', entrypoint: './web', dependsOn: ['database']},
			]).success,
		).toBe(true)
	})

	it('rejects a direct and indirect dependency cycle', () => {
		const direct = AppRuntimeComponentsSchema.safeParse([
			{id: 'a', runtime: 'native-termux', entrypoint: './a', dependsOn: ['a']},
		])
		expect(direct.success).toBe(false)

		const indirect = AppRuntimeComponentsSchema.safeParse([
			{id: 'a', runtime: 'native-termux', entrypoint: './a', dependsOn: ['b']},
			{id: 'b', runtime: 'qemu-vm', entrypoint: '/usr/bin/qemu-system-aarch64', dependsOn: ['c']},
			{id: 'c', runtime: 'native-termux', entrypoint: './c', dependsOn: ['a']},
		])
		expect(indirect.success).toBe(false)
		if (!indirect.success) {
			expect(indirect.error.issues.some((issue) => issue.message.includes('a -> b -> c -> a'))).toBe(true)
		}
	})

	it('requires a bootable source for QEMU virtual machines', () => {
		const withoutBootSource = AppRuntimeComponentsSchema.safeParse([
			{id: 'vm', runtime: 'qemu-vm', entrypoint: 'qemu-system-aarch64', qemu: {diskImage: 'vm.qcow2'}},
		])
		expect(withoutBootSource.success).toBe(false)

		const withKernel = AppRuntimeComponentsSchema.safeParse([
			{id: 'vm', runtime: 'qemu-vm', entrypoint: 'qemu-system-aarch64', qemu: {diskImage: 'vm.qcow2', kernel: 'Image'}},
		])
		expect(withKernel.success).toBe(true)
	})

	it('rejects an initrd without a kernel', () => {
		const result = AppRuntimeComponentsSchema.safeParse([
			{
				id: 'vm',
				runtime: 'qemu-vm',
				entrypoint: 'qemu-system-aarch64',
				qemu: {diskImage: 'vm.qcow2', firmware: 'firmware.fd', initrd: 'initrd.img'},
			},
		])
		expect(result.success).toBe(false)
	})

	it('allows QEMU to emulate an x86_64 guest on ARM64', () => {
		const components = AppRuntimeComponentsSchema.parse([
			{
				id: 'x64-vm',
				runtime: 'qemu-vm',
				architecture: 'x64',
				entrypoint: 'qemu-system-x86_64',
				qemu: {diskImage: 'vm.qcow2', kernel: 'vmlinuz'},
			},
		])
		expect(
			planAppRuntime(
				components,
				{
					'native-termux': true,
					'linux-userspace': true,
					'qemu-vm': true,
				},
				'arm64',
			),
		).toMatchObject([{componentId: 'x64-vm', status: 'ready'}])
	})

	it('keeps runtime planning independent per component', () => {
		const components = AppRuntimeComponentsSchema.parse([
			{id: 'native', runtime: 'native-termux', entrypoint: './native'},
			{id: 'vm', runtime: 'qemu-vm', entrypoint: 'qemu-system-aarch64', qemu: {diskImage: 'vm.qcow2', kernel: 'Image'}},
		])
		expect(
			planAppRuntime(
				components,
				{
					'native-termux': true,
					'linux-userspace': false,
					'qemu-vm': false,
				},
				'arm64',
			),
		).toMatchObject([
			{componentId: 'native', status: 'ready'},
			{componentId: 'vm', status: 'unsupported'},
		])
	})
})
