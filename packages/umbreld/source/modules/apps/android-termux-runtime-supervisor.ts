import {spawn, type ChildProcess} from 'node:child_process'
import {constants} from 'node:fs'
import {access, mkdir, open, realpath} from 'node:fs/promises'
import nodePath from 'node:path'

import {planAppRuntime, type AppRuntimeComponent, type AppRuntimePlan} from './runtime-components.ts'

export type RuntimeProcessState = 'starting' | 'running' | 'stopped' | 'error'

export type RuntimeProcessStatus = {
	appId: string
	componentId: string
	runtime: AppRuntimeComponent['runtime']
	state: RuntimeProcessState
	pid?: number
	exitCode?: number | null
	error?: string
}

type ManagedProcess = {
	child: ChildProcess
	status: RuntimeProcessStatus
	logPath: string
}

/**
 * Per-component process supervisor for Android/Termux.
 *
 * Native components run as ordinary Termux child processes. QEMU components
 * run as separate QEMU processes, allowing a single app to mix both. This
 * class intentionally does not translate Docker Compose or claim that proot
 * is a virtual machine.
 */
export default class AndroidTermuxRuntimeSupervisor {
	#processes = new Map<string, ManagedProcess>()
	#starting = new Map<string, Promise<RuntimeProcessStatus>>()

	#key(appId: string, componentId: string) {
		return `${appId}:${componentId}`
	}

	async #commandAvailable(command: string) {
		for (const directory of (process.env.PATH ?? '').split(nodePath.delimiter).filter(Boolean)) {
			try {
				await access(nodePath.join(directory, command), constants.X_OK)
				return true
			} catch {
				// Continue through PATH; a missing optional runtime is reported as unsupported.
			}
		}
		return false
	}

	async plan(components: AppRuntimeComponent[]): Promise<AppRuntimePlan[]> {
		const [proot, qemuImg, qemuArm64, qemuX64] = await Promise.all([
			this.#commandAvailable('proot'),
			this.#commandAvailable('qemu-img'),
			this.#commandAvailable('qemu-system-aarch64'),
			this.#commandAvailable('qemu-system-x86_64'),
		])
		const architecture = process.arch === 'arm64' ? 'arm64' : 'x64'
		const plans = planAppRuntime(
			components,
			{
				'native-termux': true,
				'linux-userspace': proot,
				'qemu-vm': qemuImg && (qemuArm64 || qemuX64),
			},
			architecture,
		)
		return plans.map((plan) => {
			const component = components.find(({id}) => id === plan.componentId)!
			if (plan.status === 'unsupported' || component.runtime !== 'qemu-vm') return plan
			const guestBinaryAvailable = component.architecture === 'x64' ? qemuX64 : qemuArm64
			if (!qemuImg || !guestBinaryAvailable) {
				return {
					...plan,
					status: 'unsupported' as const,
					reason: !qemuImg
						? 'Runtime backend unavailable: qemu-img'
						: `Runtime backend unavailable: ${component.architecture === 'x64' ? 'qemu-system-x86_64' : 'qemu-system-aarch64'}`,
				}
			}
			return plan
		})
	}

	async start(options: {
		appId: string
		appDirectory: string
		dataDirectory: string
		component: AppRuntimeComponent
		environment?: NodeJS.ProcessEnv
	}) {
		const key = this.#key(options.appId, options.component.id)
		const existing = this.#processes.get(key)
		if (existing && existing.child.exitCode === null && existing.child.signalCode === null) return existing.status
		const pending = this.#starting.get(key)
		if (pending) return pending
		const starting = this.#start(options).finally(() => this.#starting.delete(key))
		this.#starting.set(key, starting)
		return starting
	}

	async #start(options: {
		appId: string
		appDirectory: string
		dataDirectory: string
		component: AppRuntimeComponent
		environment?: NodeJS.ProcessEnv
	}) {
		const {appId, appDirectory, dataDirectory, component, environment = {}} = options
		const key = this.#key(appId, component.id)
		const existing = this.#processes.get(key)
		if (existing && existing.child.exitCode === null && existing.child.signalCode === null) {
			return existing.status
		}

		// The app data directory is created on first install. Create it before
		// resolving its canonical path; realpath() on a missing directory fails.
		await mkdir(dataDirectory, {recursive: true})
		const appRoot = await realpath(appDirectory)
		const dataRoot = await realpath(dataDirectory)
		let command = component.entrypoint
		let args = component.args
		if (component.runtime === 'native-termux') {
			if (!command.startsWith('./') && !nodePath.isAbsolute(command)) {
				throw new Error(
					`[runtime-entrypoint-invalid] Native entrypoint must be a relative path beginning with ./: ${command}`,
				)
			}
			const resolved = await realpath(nodePath.resolve(appRoot, command))
			if (resolved !== appRoot && !resolved.startsWith(appRoot + nodePath.sep)) {
				throw new Error('[runtime-entrypoint-invalid] Entrypoint escapes the app directory')
			}
			command = resolved
		} else if (component.runtime === 'linux-userspace') {
			if (!component.rootfs) throw new Error('[runtime-rootfs-missing] Linux userspace component has no rootfs')
			const rootfs = await realpath(nodePath.resolve(appRoot, component.rootfs))
			if (rootfs !== appRoot && !rootfs.startsWith(appRoot + nodePath.sep)) {
				throw new Error('[runtime-rootfs-invalid] Root filesystem escapes the app directory')
			}
			if (!nodePath.posix.isAbsolute(component.entrypoint)) {
				throw new Error('[runtime-entrypoint-invalid] Linux userspace entrypoint must be an absolute guest path')
			}
			command = 'proot'
			args = ['-0', '-r', rootfs, '-w', '/', '-b', `${appRoot}:/app`, '-b', `${dataRoot}:/app-data`]
			// Expose only common pseudo-devices and /proc. Never bind Android's
			// complete /dev or /sys trees into an app rootfs. PRoot still shares
			// Android's kernel and is not a VM or a security boundary.
			for (const hostPath of ['/dev/null', '/dev/zero', '/dev/random', '/dev/urandom', '/proc']) {
				try {
					await access(hostPath)
					args.push('-b', hostPath)
				} catch {
					// Optional host interface is unavailable on this Android build.
				}
			}
			args.push('--', component.entrypoint, ...component.args)
		} else if (component.runtime === 'qemu-vm') {
			const vm = component.qemu
			if (!vm) throw new Error('[runtime-qemu-config-missing] QEMU VM configuration is required')
			const diskPath = nodePath.resolve(dataRoot, vm.diskImage)
			if (diskPath === dataRoot || !diskPath.startsWith(dataRoot + nodePath.sep)) {
				throw new Error('[runtime-qemu-disk-invalid] VM disk must stay inside the app data directory')
			}
			await mkdir(nodePath.dirname(diskPath), {recursive: true})
			const diskParent = await realpath(nodePath.dirname(diskPath))
			if (diskParent !== dataRoot && !diskParent.startsWith(dataRoot + nodePath.sep)) {
				throw new Error('[runtime-qemu-disk-invalid] VM disk parent resolves outside the app data directory')
			}
			try {
				await access(diskPath)
				const existingDisk = await realpath(diskPath)
				if (!existingDisk.startsWith(dataRoot + nodePath.sep)) {
					throw new Error('[runtime-qemu-disk-invalid] Existing VM disk resolves outside the app data directory')
				}
			} catch (error) {
				if (error instanceof Error && error.message.includes('[runtime-qemu-disk-invalid]')) throw error
				await new Promise<void>((resolve, reject) => {
					const disk = spawn('qemu-img', ['create', '-f', 'qcow2', diskPath, `${vm.diskSizeGiB}G`], {
						stdio: 'ignore',
						shell: false,
					})
					disk.once('error', reject)
					disk.once('exit', (code) => (code === 0 ? resolve() : reject(new Error(`qemu-img exited with code ${code}`))))
				})
			}
			const isX64Guest = component.architecture === 'x64'
			command = isX64Guest ? 'qemu-system-x86_64' : 'qemu-system-aarch64'
			const machine = vm.machine ?? (isX64Guest ? 'q35' : 'virt')
			const networkDevice = isX64Guest ? 'virtio-net-pci,netdev=net0' : 'virtio-net-device,netdev=net0'
			const forwardedPorts = component.ports.map((port) => `hostfwd=tcp:127.0.0.1:${port}-:${port}`)
			const userNetwork = ['user', 'id=net0', ...forwardedPorts].join(',')
			args = [
				'-machine',
				machine,
				'-cpu',
				'max',
				'-smp',
				String(vm.cpus),
				'-m',
				String(vm.memoryMiB),
				'-drive',
				`file=${diskPath},if=virtio,format=qcow2`,
				'-netdev',
				userNetwork,
				'-device',
				networkDevice,
				'-nographic',
				'-monitor',
				'none',
			]
			if (vm.firmware) {
				const firmware = await realpath(nodePath.resolve(appRoot, vm.firmware))
				if (firmware === appRoot || !firmware.startsWith(appRoot + nodePath.sep))
					throw new Error('[runtime-qemu-firmware-invalid] Firmware escapes the app directory')
				args.push('-bios', firmware)
			}
			if (vm.kernel) {
				const kernel = await realpath(nodePath.resolve(appRoot, vm.kernel))
				if (kernel === appRoot || !kernel.startsWith(appRoot + nodePath.sep))
					throw new Error('[runtime-qemu-kernel-invalid] Kernel escapes the app directory')
				args.push('-kernel', kernel)
			}
			if (vm.initrd) {
				const initrd = await realpath(nodePath.resolve(appRoot, vm.initrd))
				if (initrd === appRoot || !initrd.startsWith(appRoot + nodePath.sep))
					throw new Error('[runtime-qemu-initrd-invalid] Initrd escapes the app directory')
				args.push('-initrd', initrd)
			}
			if (vm.kernelArgs) args.push('-append', vm.kernelArgs)
			args.push(...component.args)
		} else if (!nodePath.isAbsolute(command) && command.includes('/')) {
			throw new Error('[runtime-qemu-invalid] QEMU binary must be an absolute path or a command on PATH')
		}

		const logDirectory = nodePath.join(dataRoot, 'runtime-logs')
		await mkdir(logDirectory, {recursive: true})
		const logPath = nodePath.join(logDirectory, `${component.id}.log`)
		const log = await open(logPath, 'a')
		const status: RuntimeProcessStatus = {
			appId,
			componentId: component.id,
			runtime: component.runtime,
			state: 'starting',
		}
		const child = spawn(command, args, {
			cwd: appRoot,
			env: {...process.env, ...environment, UMBREL_APP_ID: appId, UMBREL_APP_DATA_DIR: dataRoot},
			stdio: ['ignore', log.fd, log.fd],
			shell: false,
			detached: false,
		})
		status.pid = child.pid
		this.#processes.set(key, {child, status, logPath})

		child.once('exit', (code, signal) => {
			status.state = code === 0 || signal ? 'stopped' : 'error'
			status.exitCode = code
			if (signal) status.error = `Process exited from signal ${signal}`
		})
		const spawned = new Promise<void>((resolve, reject) => {
			child.once('spawn', () => {
				status.state = 'running'
				resolve()
			})
			child.once('error', (error) => {
				status.state = 'error'
				status.error = error.message
				this.#processes.delete(key)
				reject(error)
			})
		})
		await log.close()
		await spawned
		return status
	}

	async stop(appId: string, componentId: string, gracePeriodMs = 5_000) {
		const key = this.#key(appId, componentId)
		const managed = this.#processes.get(key)
		if (!managed) return {appId, componentId, state: 'stopped' as const}
		const {child, status} = managed
		if (child.exitCode !== null || child.signalCode !== null) {
			this.#processes.delete(key)
			return status
		}

		child.kill('SIGTERM')
		await Promise.race([
			new Promise<void>((resolve) => child.once('exit', () => resolve())),
			new Promise<void>((resolve) => setTimeout(resolve, gracePeriodMs)),
		])
		if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL')
		this.#processes.delete(key)
		status.state = 'stopped'
		return status
	}

	async stopApp(appId: string) {
		const prefix = `${appId}:`
		await Promise.all(
			[...this.#starting.entries()]
				.filter(([key]) => key.startsWith(prefix))
				.map(([, pending]) => pending.catch(() => undefined)),
		)
		const components = [...this.#processes.keys()]
			.filter((key) => key.startsWith(prefix))
			.map((key) => key.slice(prefix.length))
		return Promise.all(components.map((componentId) => this.stop(appId, componentId)))
	}

	list(appId?: string) {
		return [...this.#processes.values()]
			.map(({status}) => status)
			.filter((status) => appId === undefined || status.appId === appId)
	}
}
