import {randomUUID} from 'node:crypto'
import fsp from 'node:fs/promises'
import os from 'node:os'
import nodePath from 'node:path'

import fse from 'fs-extra'
import {afterEach, describe, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import type {MachineDefinition} from './domain.ts'
import {MACHINE_INSTALL_COMMAND_TIMEOUT_MS, MACHINE_INSTALL_SHORT_COMMAND_TIMEOUT_MS} from './install-command.ts'
import Libvirt, {
	assertNotDifferencingVhd,
	assertStandaloneQcow2,
	holdConvertedDisk,
	audioDevicesForSlot,
	buildWindows98Mbr,
	createWithGraphicsFallback,
	findGpuRenderNode,
	isClipboardAgentConnected,
	isGuestAgentConnected,
	isMissingDomainError,
	parseQemuImgProgress,
	parseDomainResourceStats,
	MACHINE_SHORT_CONTROL_TIMEOUT_MS,
	qemuImageConvertArguments,
	qemuImageFormatForPath,
	qemuImageInfoArguments,
	supportsVirglGraphics,
} from './libvirt.ts'

const execaMock = vi.hoisted(() =>
	vi.fn(async (_command?: string, _arguments?: string[], _options?: Record<string, unknown>) => ({
		stdout: '',
		stderr: '',
		exitCode: 0,
	})),
)

const {execa: realExeca} = await vi.importActual<typeof import('execa')>('execa')
vi.mock('execa', () => ({execa: execaMock}))

// Sandboxed commands land in the same mock, with what each was allowed
// recorded beside it
type RecordedSandbox = {
	readablePaths: string[]
	writablePaths: Array<string | {path: string; descriptor: number}>
	memoryLimit?: number
	user?: unknown
}
const sandboxes = vi.hoisted(() => [] as RecordedSandbox[])
vi.mock('../utilities/sandbox.ts', () => ({
	GiB: 1024 ** 3,
	sandboxed: (command: string, arguments_: string[], sandbox: RecordedSandbox, options?: any) => {
		sandboxes.push(sandbox)
		return execaMock(command, arguments_, options)
	},
}))

const temporaryDirectories: string[] = []

afterEach(async () => {
	sandboxes.length = 0
	execaMock.mockReset()
	execaMock.mockResolvedValue({stdout: '', stderr: '', exitCode: 0})
	await Promise.all(temporaryDirectories.splice(0).map((directory) => fse.remove(directory)))
})

function definition(overrides: Partial<MachineDefinition> = {}): MachineDefinition {
	return {
		version: 1,
		id: randomUUID(),
		name: 'Test machine',
		osId: 'ubuntu',
		osName: 'Ubuntu Desktop',
		osVersion: 'Ubuntu 26.04 LTS',
		osVariant: 'Desktop',
		arch: 'amd64',
		platformProfile: 'modern-x86',
		machineType: 'pc-q35-9.2',
		firmware: 'uefi',
		uuid: randomUUID(),
		macAddress: '02:00:00:00:00:01',
		diskSizeGb: 20,
		cores: 2,
		memoryMb: 4_096,
		autostart: false,
		pinned: false,
		createdAt: 1,
		portForwards: [],
		...overrides,
	}
}

describe('virgl graphics', () => {
	test('selects the first character render device and ignores ordinary files', async () => {
		const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-render-nodes-'))
		temporaryDirectories.push(root)
		await fsp.writeFile(nodePath.join(root, 'renderD128'), 'not a device')
		await fsp.symlink('/dev/null', nodePath.join(root, 'renderD129'))

		await expect(findGpuRenderNode(root)).resolves.toBe(nodePath.join(root, 'renderD129'))
	})

	test('returns no render node when the host has no GPU device', async () => {
		await expect(findGpuRenderNode('/path/that/does/not/exist')).resolves.toBeUndefined()
	})

	test('only enables virgl for built-in modern Linux desktops', () => {
		expect(supportsVirglGraphics(definition())).toBe(true)
		expect(supportsVirglGraphics(definition({osId: 'omarchy'}))).toBe(true)
		expect(supportsVirglGraphics(definition({osId: 'omarchy', osVariant: undefined}))).toBe(true)
		expect(supportsVirglGraphics(definition({arch: 'arm64', platformProfile: 'modern-arm64'}))).toBe(true)
		expect(supportsVirglGraphics(definition({osId: 'android', osVariant: undefined}))).toBe(true)
		expect(supportsVirglGraphics(definition({osVariant: 'Server'}))).toBe(false)
		expect(supportsVirglGraphics(definition({osId: 'custom'}))).toBe(false)
		expect(supportsVirglGraphics(definition({osId: 'windows-11'}))).toBe(false)
		expect(supportsVirglGraphics(definition({platformProfile: 'legacy-x86'}))).toBe(false)
	})

	test('starts directly with software graphics when no render node exists', async () => {
		const create = vi.fn(async () => {})
		const onFallback = vi.fn()

		await createWithGraphicsFallback(undefined, create, onFallback)

		expect(create).toHaveBeenCalledOnce()
		expect(create).toHaveBeenCalledWith()
		expect(onFallback).not.toHaveBeenCalled()
	})

	test('retries with software graphics when accelerated startup fails', async () => {
		const error = new Error('EGL initialization failed')
		const create = vi.fn(async (renderNode?: string) => {
			if (renderNode) throw error
		})
		const onFallback = vi.fn()

		await createWithGraphicsFallback('/dev/dri/renderD128', create, onFallback)

		expect(create.mock.calls).toEqual([['/dev/dri/renderD128'], []])
		expect(onFallback).toHaveBeenCalledWith(error)
	})
})

describe('clipboard agent', () => {
	test('reads whether the guest opened the vdagent port from the live domain XML', () => {
		const channel = (state: string) =>
			`<channel type='qemu-vdagent'><source><clipboard copypaste='yes'/><mouse mode='server'/></source><target type='virtio' name='com.redhat.spice.0' state='${state}'/><alias name='channel0'/></channel>`
		const guestAgent =
			"<channel type='unix'><target type='virtio' name='org.qemu.guest_agent.0' state='connected'/></channel>"

		expect(isClipboardAgentConnected(`<devices>${channel('connected')}</devices>`)).toBe(true)
		expect(isClipboardAgentConnected(`<devices>${channel('disconnected')}${guestAgent}</devices>`)).toBe(false)
		expect(isClipboardAgentConnected('<devices></devices>')).toBe(false)
	})
})

describe('guest agent', () => {
	const port = (state?: string) =>
		`<channel type='unix'><source mode='bind' path='/run/libvirt/qemu/channel/3-umbrel-machine-ha/org.qemu.guest_agent.0'/><target type='virtio' name='org.qemu.guest_agent.0'${state ? ` state='${state}'` : ''}/><alias name='channel1'/></channel>`
	const clipboard =
		"<channel type='qemu-vdagent'><target type='virtio' name='com.redhat.spice.0' state='connected'/></channel>"
	const libvirt = () =>
		new Libvirt({logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})}} as unknown as Umbreld)

	test('reads whether the agent is listening, and tells a machine without the port apart', () => {
		expect(isGuestAgentConnected(`<devices>${port('connected')}</devices>`)).toBe(true)
		expect(isGuestAgentConnected(`<devices>${clipboard}${port('disconnected')}</devices>`)).toBe(false)
		expect(isGuestAgentConnected(`<devices>${port()}</devices>`)).toBe(false)
		expect(isGuestAgentConnected(`<devices>${clipboard}</devices>`)).toBeUndefined()
	})

	test.each(['shutdown', 'reboot'] as const)('holds a %s until the agent is listening', async (action) => {
		vi.useFakeTimers()
		try {
			let dumps = 0
			let asked = false
			execaMock.mockImplementation(async (command?: string, args?: string[]) => {
				if (args?.includes('domstate'))
					return {stdout: asked && action === 'shutdown' ? 'shut off' : 'running', stderr: '', exitCode: 0}
				if (args?.includes('dumpxml')) {
					// Asking before the agent is up would press a power button the guest doesn't have
					expect(asked).toBe(false)
					return {stdout: port(++dumps < 3 ? 'disconnected' : 'connected'), stderr: '', exitCode: 0}
				}
				if (args?.includes(action)) asked = true
				return {stdout: '', stderr: '', exitCode: 0}
			})

			const done = action === 'shutdown' ? libvirt().stop('ha') : libvirt().restart('ha')
			await vi.advanceTimersByTimeAsync(5_000)
			await done
			expect(dumps).toBe(3)
			expect(asked).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})

	test('asks a machine without the port straight away', async () => {
		const calls: string[] = []
		execaMock.mockImplementation(async (_command?: string, args?: string[]) => {
			calls.push(args![2])
			if (args?.includes('domstate'))
				return {stdout: calls.includes('shutdown') ? 'shut off' : 'running', stderr: '', exitCode: 0}
			if (args?.includes('dumpxml')) return {stdout: `<devices>${clipboard}</devices>`, stderr: '', exitCode: 0}
			return {stdout: '', stderr: '', exitCode: 0}
		})

		await libvirt().stop('ubuntu')
		expect(calls.slice(0, 3)).toEqual(['domstate', 'dumpxml', 'shutdown'])
	})

	test('still asks a guest whose agent never comes up', async () => {
		vi.useFakeTimers()
		try {
			let asked = false
			execaMock.mockImplementation(async (_command?: string, args?: string[]) => {
				if (args?.includes('domstate')) return {stdout: asked ? 'shut off' : 'running', stderr: '', exitCode: 0}
				if (args?.includes('dumpxml')) return {stdout: port('disconnected'), stderr: '', exitCode: 0}
				if (args?.includes('shutdown')) asked = true
				return {stdout: '', stderr: '', exitCode: 0}
			})

			const done = libvirt().stop('ha')
			await vi.advanceTimersByTimeAsync(25_000)
			await done
			expect(asked).toBe(true)
		} finally {
			vi.useRealTimers()
		}
	})
})

describe('machine audio slots', () => {
	test('maps each slot to an independent snd-aloop playback/capture pair', () => {
		expect(audioDevicesForSlot(0)).toEqual({
			cardIndex: 8,
			playback: 'hw:8,0,0',
			capture: 'hw:8,1,0',
			playbackStatus: '/proc/asound/card8/pcm0p/sub0/status',
		})
		expect(audioDevicesForSlot(12)).toEqual({
			cardIndex: 9,
			playback: 'hw:9,0,4',
			capture: 'hw:9,1,4',
			playbackStatus: '/proc/asound/card9/pcm0p/sub4/status',
		})
		expect(audioDevicesForSlot(63)).toEqual({
			cardIndex: 15,
			playback: 'hw:15,0,7',
			capture: 'hw:15,1,7',
			playbackStatus: '/proc/asound/card15/pcm0p/sub7/status',
		})
		expect(() => audioDevicesForSlot(64)).toThrow('[machine-audio-slot-invalid]')
	})
})

describe('qemu-img conversion progress', () => {
	test('parses the newest streamed percentage', () => {
		expect(parseQemuImgProgress('    (12.34/100%)\r    (67.89/100%)\r')).toBe(67.89)
		expect(parseQemuImgProgress('no progress here')).toBeUndefined()
	})
})

describe('qemu-img input format', () => {
	test.each([
		['disk.qcow2', 'qcow2'],
		['disk.img', 'raw'],
		['disk.vmdk', 'vmdk'],
		['disk.vdi', 'vdi'],
		['disk.vhdx', 'vhdx'],
		['disk.vhd', 'vpc'],
	])('maps %s to an explicit %s driver', (path, expected) => {
		expect(qemuImageFormatForPath(path)).toBe(expected)
	})

	test('rejects formats that would require qemu-img probing', () => {
		expect(() => qemuImageFormatForPath('disk.unknown')).toThrow('[machine-image-format-unsupported]')
	})

	test('passes the selected input driver to both inspection and conversion', () => {
		expect(qemuImageInfoArguments('/input/disk.vmdk', 'vmdk')).toEqual([
			'info',
			'-f',
			'vmdk',
			'--output=json',
			'/input/disk.vmdk',
		])
		expect(qemuImageConvertArguments('/input/disk.vmdk', '/output/disk.qcow2', 'vmdk')).toEqual([
			'convert',
			'-p',
			'-f',
			'vmdk',
			'-O',
			'qcow2',
			'/input/disk.vmdk',
			'/output/disk.qcow2',
		])
	})

	// The start of a qcow2 file as qemu-img writes it, with fields set on top
	function qcow2Header(fields: {version?: number; backingFile?: boolean; incompatibleFeatures?: bigint} = {}) {
		const header = Buffer.alloc(112)
		header.writeUInt32BE(0x514649fb, 0)
		header.writeUInt32BE(fields.version ?? 3, 4)
		if (fields.backingFile) {
			header.writeBigUInt64BE(112n, 8)
			header.writeUInt32BE(16, 16)
		}
		header.writeBigUInt64BE(fields.incompatibleFeatures ?? 0n, 72)
		return header
	}

	async function diskWith(contents: Buffer) {
		const directory = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-qcow2-header-'))
		temporaryDirectories.push(directory)
		const disk = nodePath.join(directory, 'disk.qcow2')
		await fsp.writeFile(disk, contents)
		return disk
	}

	async function checkHeader(contents: Buffer) {
		const handle = await fsp.open(await diskWith(contents), 'r')
		try {
			await assertStandaloneQcow2(handle)
		} finally {
			await handle.close()
		}
	}

	test.each([
		['as qemu-img writes it', qcow2Header()],
		['in the older version 2', qcow2Header({version: 2})],
		// Bits that say how the disk itself is laid out, not where its data is
		['with other incompatible features', qcow2Header({incompatibleFeatures: 0b11011n})],
	])('accepts a converted disk %s', async (_name, contents) => {
		await expect(checkHeader(contents)).resolves.toBeUndefined()
	})

	test.each([
		['names a backing file', qcow2Header({backingFile: true})],
		['keeps its data in another file', qcow2Header({incompatibleFeatures: 0b100n})],
		['is not qcow2', Buffer.from('KDMV'.padEnd(112, '\0'))],
		['is a version this does not know', qcow2Header({version: 4})],
		['is too short to be one', Buffer.from('QFI')],
		// What is missing is not taken to be zero, which would read as naming nothing
		['ends after its version', qcow2Header().subarray(0, 8)],
		['ends before its features', qcow2Header().subarray(0, 79)],
	])('refuses a converted disk that %s', async (_name, contents) => {
		await expect(checkHeader(contents)).rejects.toThrow('[machine-disk-not-standalone]')
	})

	test.each(['a link to another disk', 'a second name for another disk', 'a directory', 'a pipe', 'nothing'])(
		'refuses %s where the converted disk should be, and never touches what it leads to',
		async (kind) => {
			const output = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-convert-disk-'))
			temporaryDirectories.push(output)
			// Another machine's disk, which passes every check on its own
			const other = nodePath.join(output, 'other-machine.qcow2')
			await fsp.writeFile(other, qcow2Header())
			execaMock.mockImplementation(async (command, arguments_ = []) => {
				const disk = arguments_.at(-1)!
				if (arguments_[0] === 'convert') {
					if (kind === 'a link to another disk') await fsp.symlink(other, disk)
					if (kind === 'a second name for another disk') await fsp.link(other, disk)
					if (kind === 'a directory') await fsp.mkdir(disk)
					if (kind === 'a pipe') await realExeca('mkfifo', [disk])
				}
				return {stdout: JSON.stringify({'virtual-size': 1}), stderr: '', exitCode: 0}
			})
			const libvirt = new Libvirt({
				logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
			} as unknown as Umbreld)

			const destination = nodePath.join(output, 'disk.qcow2')
			await expect(
				libvirt.convertDisk('/input/disk.vmdk', destination, 1, 'vmdk', new AbortController().signal),
			).rejects.toThrow('[machine-disk-not-standalone]')
			// It is refused before the resize, which would have written to the other disk
			expect(execaMock.mock.calls.map(([, arguments_]) => arguments_?.[0])).toEqual(['info', 'convert'])
			expect(await fsp.readdir(output)).toEqual(['other-machine.qcow2'])
			expect(await fsp.readFile(other)).toEqual(qcow2Header())
		},
	)

	test('holds the converted disk, so the resize and the check act on that file whatever its name leads to', async () => {
		const disk = await diskWith(qcow2Header())
		const handle = await holdConvertedDisk(disk)
		try {
			// Its name is given to a disk that names a backing file
			await fsp.rename(disk, `${disk}.moved`)
			await fsp.writeFile(disk, qcow2Header({backingFile: true}))
			await expect(assertStandaloneQcow2(handle)).resolves.toBeUndefined()
			expect((await handle.stat()).ino).toBe((await fsp.stat(`${disk}.moved`)).ino)
		} finally {
			await handle.close()
		}
	})

	test('refuses what a taken-over conversion wrote, and qemu-img is not asked', async () => {
		const output = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-convert-disk-'))
		temporaryDirectories.push(output)
		execaMock.mockImplementation(async (_command, arguments_ = []) => {
			if (arguments_[0] === 'convert') await fsp.writeFile(arguments_.at(-1)!, qcow2Header({backingFile: true}))
			return {stdout: JSON.stringify({'virtual-size': 1}), stderr: '', exitCode: 0}
		})
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)

		await expect(
			libvirt.convertDisk(
				'/input/disk.vmdk',
				nodePath.join(output, 'disk.qcow2'),
				1,
				'vmdk',
				new AbortController().signal,
			),
		).rejects.toThrow('[machine-disk-not-standalone]')
		// Inspecting, converting and resizing: nothing after that runs qemu-img
		expect(execaMock.mock.calls.map(([, arguments_]) => arguments_?.[0])).toEqual(['info', 'convert', 'resize'])
		// It never left the directory it was converted in
		expect(await fsp.readdir(output)).toEqual([])
	})

	// Stands in for qemu-img: inspection reports a size, conversion writes the disk
	async function convertDiskWithMockedQemuImg(source: string, format: 'raw' | 'qcow2' | 'vmdk', signal: AbortSignal) {
		const output = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-convert-disk-'))
		temporaryDirectories.push(output)
		// A disk kept in a folder of the user's has that folder's files beside it
		await fsp.writeFile(nodePath.join(output, 'neighbour.txt'), 'neighbour')
		const destination = nodePath.join(output, 'disk.qcow2')
		execaMock.mockImplementation(async (_command, arguments_ = []) => {
			if (arguments_[0] === 'convert') await fsp.writeFile(arguments_.at(-1)!, qcow2Header(), {mode: 0o6777})
			return {stdout: JSON.stringify({'virtual-size': 1}), stderr: '', exitCode: 0}
		})
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		await libvirt.convertDisk(source, destination, 1, format, signal)
		return {output, destination}
	}

	test.each([
		['raw', '/input/disk.img'],
		['qcow2', '/input/disk.qcow2'],
		// A VMDK descriptor can name other files as its extents: it sees none
		['vmdk', '/input/disk.vmdk'],
	] as const)('shows qemu-img a %s image and nothing else it could name', async (format, source) => {
		const {output, destination} = await convertDiskWithMockedQemuImg(source, format, new AbortController().signal)

		// Inspecting, converting, then resizing what was converted
		expect(sandboxes.map(({readablePaths}) => readablePaths)).toEqual([[source], [source], []])
		// The conversion writes into a directory of its own, never the one the
		// disk ends up in, which can hold other files an image could name
		const conversionDirectory = sandboxes[1].writablePaths[0] as string
		expect(conversionDirectory).toMatch(/^.+\/disk\.qcow2\.converting-\w{6}$/)
		expect(nodePath.dirname(conversionDirectory)).toBe(output)
		// The resize is given the converted disk as a file held open, still in
		// that directory, and not a name to look up
		const converted = nodePath.join(conversionDirectory, 'disk.qcow2')
		expect(sandboxes.map(({writablePaths}) => writablePaths)).toEqual([
			[],
			[conversionDirectory],
			[{path: converted, descriptor: expect.any(Number)}],
		])
		expect(sandboxes.every(({user}) => user === 'root')).toBe(true)
		expect(sandboxes.every(({memoryLimit}) => memoryLimit === 4 * 1024 ** 3)).toBe(true)
		const calls = execaMock.mock.calls as unknown as Array<[string, string[]]>
		expect(calls[1][1].at(-1)).toBe(converted)
		expect(calls[2][1]).toEqual(['resize', '-f', 'qcow2', converted, '1G'])
		expect(destination).toBe(nodePath.join(output, 'disk.qcow2'))
		// The disk is moved into place with the mode umbreld gives it, and the directory is gone
		expect((await fsp.stat(destination)).mode & 0o7777).toBe(0o644)
		expect((await fsp.readdir(output)).sort()).toEqual(['disk.qcow2', 'neighbour.txt'])
	})

	test.each(['succeeds', 'fails'])(
		'leaves what is already beside the disk alone when the conversion %s',
		async (outcome) => {
			const output = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-convert-disk-'))
			temporaryDirectories.push(output)
			const destination = nodePath.join(output, 'disk.qcow2')
			// Folders of the user's own, named as close to the conversion's as they can be
			const existing = [`${destination}.converting`, `${destination}.converting-`, `${destination}.converting-abcdef`]
			for (const directory of existing) await fse.outputFile(nodePath.join(directory, 'disk.qcow2'), 'mine')
			execaMock.mockImplementation(async (_command, arguments_ = []) => {
				if (arguments_[0] === 'convert') {
					if (outcome === 'fails') throw new Error('conversion failed')
					await fsp.writeFile(arguments_.at(-1)!, qcow2Header())
				}
				return {stdout: JSON.stringify({'virtual-size': 1}), stderr: '', exitCode: 0}
			})
			const libvirt = new Libvirt({
				logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
			} as unknown as Umbreld)

			const conversion = libvirt.convertDisk('/input/disk.qcow2', destination, 1, 'qcow2', new AbortController().signal)
			if (outcome === 'fails') await expect(conversion).rejects.toThrow('conversion failed')
			else await conversion

			for (const directory of existing) {
				expect(await fsp.readFile(nodePath.join(directory, 'disk.qcow2'), 'utf8')).toBe('mine')
			}
			const expected = existing.map((directory) => nodePath.basename(directory))
			if (outcome === 'succeeds') expected.push('disk.qcow2')
			expect((await fsp.readdir(output)).sort()).toEqual(expected.sort())
		},
	)

	test('leaves nothing behind when the conversion fails', async () => {
		const output = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-convert-disk-'))
		temporaryDirectories.push(output)
		execaMock.mockImplementation(async (_command, arguments_ = []) => {
			if (arguments_[0] === 'convert') throw new Error('conversion failed')
			return {stdout: JSON.stringify({'virtual-size': 1}), stderr: '', exitCode: 0}
		})
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)

		await expect(
			libvirt.convertDisk(
				'/input/disk.qcow2',
				nodePath.join(output, 'disk.qcow2'),
				1,
				'qcow2',
				new AbortController().signal,
			),
		).rejects.toThrow('conversion failed')
		expect(await fsp.readdir(output)).toEqual([])
	})

	test('cancels and bounds inspection, conversion, and resize commands', async () => {
		const controller = new AbortController()
		await convertDiskWithMockedQemuImg('/input/disk.img', 'raw', controller.signal)

		const calls = execaMock.mock.calls as unknown as Array<[string, string[], Record<string, unknown>]>
		expect(calls.map(([, , options]) => options)).toEqual([
			{signal: controller.signal, timeout: MACHINE_INSTALL_SHORT_COMMAND_TIMEOUT_MS, cleanup: true},
			{signal: controller.signal, timeout: MACHINE_INSTALL_COMMAND_TIMEOUT_MS, cleanup: true},
			{signal: controller.signal, timeout: MACHINE_INSTALL_SHORT_COMMAND_TIMEOUT_MS, cleanup: true},
		])
	})
})

describe('libvirt machine resource stats', () => {
	test('parses CPU time and host RSS for every running Umbrel machine', () => {
		const stats = parseDomainResourceStats(`Domain: 'umbrel-machine-11111111-1111-4111-8111-111111111111'
  cpu.time=1500000000
  balloon.current=2097152
  balloon.rss=707476

Domain: 'unrelated-domain'
  cpu.time=999
  balloon.rss=999

Domain: 'umbrel-machine-22222222-2222-4222-8222-222222222222'
  cpu.time=2500000000
  balloon.rss=104164
`)

		expect(stats).toEqual([
			{
				id: '11111111-1111-4111-8111-111111111111',
				cpuTimeNs: 1_500_000_000,
				memoryBytes: 707_476 * 1024,
			},
			{
				id: '22222222-2222-4222-8222-222222222222',
				cpuTimeNs: 2_500_000_000,
				memoryBytes: 104_164 * 1024,
			},
		])
	})
})

describe('libvirt domain state', () => {
	test.each([
		['running', 'running'],
		['idle', 'running'],
		['blocked', 'running'],
		['paused', 'paused'],
		['pmsuspended', 'suspended'],
		['shut off', 'stopped'],
		['in shutdown', 'stopped'],
		['crashed', 'stopped'],
	] as const)('maps %s to %s', async (reported, expected) => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		execaMock.mockResolvedValueOnce({stdout: reported, stderr: '', exitCode: 0})

		await expect(libvirt.state('machine')).resolves.toBe(expected)
	})

	test('fails closed for an unrecognized successful response', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		execaMock.mockResolvedValueOnce({stdout: 'no state', stderr: '', exitCode: 0})

		await expect(libvirt.state('machine')).rejects.toThrow('[machine-state-unavailable] Unexpected state: no state')
	})

	test('only treats an explicitly missing domain as stopped', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)

		execaMock.mockResolvedValueOnce({
			stdout: '',
			stderr: "error: Domain not found: no domain with matching name 'vm'",
			exitCode: 1,
		})
		await expect(libvirt.state('missing')).resolves.toBe('stopped')
		execaMock.mockResolvedValueOnce({stdout: '', stderr: 'error: failed to connect to the hypervisor', exitCode: 1})
		await expect(libvirt.state('unknown')).rejects.toThrow('[machine-state-unavailable]')
	})

	test('force-stops a power-management-suspended domain with destroy', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		let destroyed = false
		execaMock.mockImplementation(async (command?: string, args?: string[]) => {
			if (command === 'virsh' && args?.includes('domstate')) {
				return {stdout: destroyed ? 'shut off' : 'pmsuspended', stderr: '', exitCode: 0}
			}
			if (command === 'virsh' && args?.includes('destroy')) destroyed = true
			return {stdout: '', stderr: '', exitCode: 0}
		})

		await expect(libvirt.stop('sleeping', {force: true})).resolves.toBeUndefined()
		expect(execaMock).toHaveBeenCalledWith(
			'virsh',
			['--connect', 'qemu:///system', 'destroy', 'umbrel-machine-sleeping'],
			{reject: false, timeout: 10_000},
		)
	})

	test('recognizes only libvirt missing-domain diagnostics', () => {
		expect(isMissingDomainError('Domain not found: no domain with matching name')).toBe(true)
		expect(isMissingDomainError("error: failed to get domain 'umbrel-machine-missing'")).toBe(true)
		expect(isMissingDomainError('failed to connect to the hypervisor')).toBe(false)
		expect(isMissingDomainError("error: failed to get domain 'umbrel-machine-missing': monitor unavailable")).toBe(
			false,
		)
	})
})

describe('machine firewall', () => {
	const managedDockerUserRules = [
		'-A DOCKER-USER -i umbrel-lan -o umbrel-lan -m comment --comment umbrel-machines -j ACCEPT',
		'-A DOCKER-USER -o umbrel-vm -m conntrack --ctstate DNAT -m comment --comment umbrel-machines -j ACCEPT',
		'-A DOCKER-USER -o umbrel-vm -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment umbrel-machines -j ACCEPT',
		'-A DOCKER-USER -i umbrel-vm -m comment --comment umbrel-machines -j ACCEPT',
	]
	const managedLanBridgeRule =
		'-A DOCKER-USER -i umbrel-lan -o umbrel-lan -m comment --comment umbrel-machines -j ACCEPT'
	const createLibvirt = () =>
		new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
	const calls = (command: string, prefix: string) =>
		execaMock.mock.calls
			.filter(([called, args]) => called === command && args?.join(' ').startsWith(prefix))
			.map(([, args]) => args!.join(' '))
	const mockFirewall = ({
		dockerUser = ['-N DOCKER-USER'],
		nftDockerUser = '',
		iptablesReadable = true,
		dockerUser6 = ['-N DOCKER-USER', managedLanBridgeRule],
		defaultRoute = () => 'enp1s0' as string | undefined,
	}: {
		dockerUser?: string[]
		nftDockerUser?: string
		iptablesReadable?: boolean
		// null when Docker doesn't manage ip6tables
		dockerUser6?: string[] | null
		defaultRoute?: () => string | undefined
	} = {}) =>
		execaMock.mockImplementation(async (command?: string, args: string[] = [], options: {reject?: boolean} = {}) => {
			const joined = args.join(' ')
			if (command === 'ip6tables' && joined === '-w -S DOCKER-USER') {
				if (dockerUser6) return {stdout: dockerUser6.join('\n'), stderr: '', exitCode: 0}
				return {stdout: '', stderr: 'ip6tables: No chain/target/match by that name.', exitCode: 1}
			}
			if (command === 'ip' && joined === '-json route show default') {
				const dev = defaultRoute()
				return {stdout: JSON.stringify(dev ? [{dev, metric: 100}] : []), stderr: '', exitCode: 0}
			}
			if (command === 'iptables' && joined === '-w -S DOCKER-USER') {
				if (iptablesReadable) return {stdout: dockerUser.join('\n'), stderr: '', exitCode: 0}
				const stderr = "iptables v1.8.11 (nf_tables): chain `DOCKER-USER' in table `filter' is incompatible"
				if (options.reject === false) return {stdout: '', stderr, exitCode: 1}
				throw new Error(stderr)
			}
			if (command === 'nft' && joined === '-a list chain ip filter DOCKER-USER') {
				return {stdout: nftDockerUser, stderr: '', exitCode: 0}
			}
			if (command === 'nft' && joined.includes('list chain ip libvirt_network')) {
				return {stdout: 'counter accept comment "umbrel-machines" # handle 100', stderr: '', exitCode: 0}
			}
			return {stdout: '', stderr: '', exitCode: 0}
		})

	test('writes DOCKER-USER rules with iptables so iptables can still read the filter table', async () => {
		mockFirewall()

		await createLibvirt().reconcileFirewall([])

		expect(calls('iptables', '-w -I')).toEqual([
			'-w -I DOCKER-USER -i umbrel-vm -m comment --comment umbrel-machines -j ACCEPT',
			'-w -I DOCKER-USER -o umbrel-vm -m conntrack --ctstate RELATED,ESTABLISHED -m comment --comment umbrel-machines -j ACCEPT',
			'-w -I DOCKER-USER -o umbrel-vm -m conntrack --ctstate DNAT -m comment --comment umbrel-machines -j ACCEPT',
			'-w -I DOCKER-USER -i umbrel-lan -o umbrel-lan -m comment --comment umbrel-machines -j ACCEPT',
		])
		expect(calls('nft', 'insert rule ip filter')).toEqual([])
	})

	test('lets bridged traffic cross the LAN bridge despite Docker dropping forwarded IPv4 and IPv6', async () => {
		mockFirewall({dockerUser6: ['-N DOCKER-USER', managedLanBridgeRule, '-A DOCKER-USER -j RETURN']})

		await createLibvirt().reconcileFirewall([])

		expect(calls('iptables', '-w -I')).toContain(
			'-w -I DOCKER-USER -i umbrel-lan -o umbrel-lan -m comment --comment umbrel-machines -j ACCEPT',
		)
		// The IPv6 rule is replaced, not stacked
		expect(calls('ip6tables', '-w -D')).toEqual([`-w ${managedLanBridgeRule.replace(/^-A/, '-D')}`])
		expect(calls('ip6tables', '-w -I')).toEqual([
			'-w -I DOCKER-USER -i umbrel-lan -o umbrel-lan -m comment --comment umbrel-machines -j ACCEPT',
		])
	})

	test('skips IPv6 when Docker does not manage ip6tables', async () => {
		mockFirewall({dockerUser: ['-N DOCKER-USER', ...managedDockerUserRules], dockerUser6: null})

		await createLibvirt().reconcileFirewall([])
		expect(calls('ip6tables', '-w -I')).toEqual([])

		// And a missing IPv6 chain doesn't count as missing rules
		execaMock.mockClear()
		await createLibvirt().ensureFirewall([])
		expect(calls('iptables', '-w -I')).toEqual([])
	})

	test('reinstalls the IPv6 LAN bridge rule when it goes missing', async () => {
		mockFirewall({dockerUser: ['-N DOCKER-USER', ...managedDockerUserRules], dockerUser6: ['-N DOCKER-USER']})

		await createLibvirt().ensureFirewall([])

		expect(calls('ip6tables', '-w -I')).toHaveLength(1)
	})

	test('replaces only its own DOCKER-USER rules', async () => {
		mockFirewall({dockerUser: ['-N DOCKER-USER', ...managedDockerUserRules, '-A DOCKER-USER -j RETURN']})

		await createLibvirt().reconcileFirewall([])

		expect(calls('iptables', '-w -D')).toEqual(managedDockerUserRules.map((rule) => `-w ${rule.replace(/^-A/, '-D')}`))
	})

	test('removes DOCKER-USER rules older versions wrote with nft', async () => {
		mockFirewall({
			nftDockerUser: [
				'oifname "umbrel-vm" ct status dnat counter packets 0 bytes 0 accept comment "umbrel-machines" # handle 7',
				'counter packets 0 bytes 0 return # handle 4',
			].join('\n'),
		})

		await createLibvirt().reconcileFirewall([])

		expect(calls('nft', 'delete rule ip filter DOCKER-USER')).toEqual(['delete rule ip filter DOCKER-USER handle 7'])
		expect(calls('iptables', '-w -I')).toHaveLength(4)
	})

	test('leaves a complete rule set in place', async () => {
		mockFirewall({dockerUser: ['-N DOCKER-USER', ...managedDockerUserRules]})

		await createLibvirt().ensureFirewall([])

		expect(calls('iptables', '-w -I')).toEqual([])
	})

	test('reinstalls DOCKER-USER rules that have gone missing', async () => {
		mockFirewall({dockerUser: ['-N DOCKER-USER', managedDockerUserRules[0]]})

		await createLibvirt().ensureFirewall([])

		expect(calls('iptables', '-w -D')).toHaveLength(1)
		expect(calls('iptables', '-w -I')).toHaveLength(4)
	})

	test('rebinds port forwards when Umbrel moves to another LAN interface', async () => {
		let lanInterface: string | undefined = 'enp1s0'
		mockFirewall({dockerUser: ['-N DOCKER-USER', ...managedDockerUserRules], defaultRoute: () => lanInterface})
		const forwarded = definition({
			ipAddress: '10.203.0.2',
			portForwards: [{id: 'ssh', protocol: 'tcp', hostPort: 40_022, guestPort: 22}],
		})
		const libvirt = createLibvirt()
		const rulesets = () =>
			execaMock.mock.calls
				.filter(([command, args]) => command === 'nft' && args?.join(' ') === '-f -')
				.map(([, , options]) => String(options?.input))
		await libvirt.reconcileFirewall([forwarded])
		expect(rulesets().at(-1)).toContain('iifname "enp1s0" fib daddr type local tcp dport 40022')

		// Nothing changed, so nothing is rewritten
		vi.setSystemTime(Date.now() + 10_000)
		await libvirt.ensureFirewall([forwarded])
		expect(rulesets()).toHaveLength(1)

		// While the address is moving there's no default route, so leave the rules
		lanInterface = undefined
		vi.setSystemTime(Date.now() + 10_000)
		await libvirt.ensureFirewall([forwarded])
		expect(rulesets()).toHaveLength(1)

		// Once it's on the bridge bridged machines join the LAN through, follow it
		lanInterface = 'umbrel-lan'
		vi.setSystemTime(Date.now() + 10_000)
		await libvirt.ensureFirewall([forwarded])
		expect(rulesets()).toHaveLength(2)
		expect(rulesets().at(-1)).toContain('iifname "umbrel-lan" fib daddr type local tcp dport 40022')
		vi.useRealTimers()
	})

	test('waits for the default route while Umbrel moves onto or off the LAN bridge', async () => {
		let lookups = 0
		mockFirewall({defaultRoute: () => (++lookups < 3 ? undefined : 'umbrel-lan')})
		const forwarded = definition({
			ipAddress: '10.203.0.2',
			portForwards: [{id: 'ssh', protocol: 'tcp', hostPort: 40_022, guestPort: 22}],
		})

		await createLibvirt().reconcileFirewall([forwarded])

		expect(lookups).toBe(3)
		const ruleset = execaMock.mock.calls.find(([command, args]) => command === 'nft' && args?.join(' ') === '-f -')
		expect(String(ruleset?.[2]?.input)).toContain('iifname "umbrel-lan" fib daddr type local tcp dport 40022')
	})

	test('gives up on port forwards when Umbrel stays off the network', async () => {
		vi.useFakeTimers()
		try {
			mockFirewall({defaultRoute: () => undefined})
			const forwarded = definition({
				ipAddress: '10.203.0.2',
				portForwards: [{id: 'ssh', protocol: 'tcp', hostPort: 40_022, guestPort: 22}],
			})

			const reconcile = expect(createLibvirt().reconcileFirewall([forwarded])).rejects.toThrow(
				'[machine-lan-interface-unavailable]',
			)
			await vi.advanceTimersByTimeAsync(31_000)
			await reconcile
		} finally {
			vi.useRealTimers()
		}
	})

	test('does not stack duplicate rules when iptables cannot read DOCKER-USER', async () => {
		mockFirewall({iptablesReadable: false})

		await expect(createLibvirt().ensureFirewall([])).rejects.toThrow('incompatible')
		expect(calls('iptables', '-w -I')).toEqual([])
	})
})

describe('installation media eject', () => {
	test('ejects both Omarchy CDs after setup', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		const machine = definition({osId: 'omarchy', installMedia: 'media/install.iso', seedMedia: 'media/seed.iso'})
		execaMock.mockResolvedValueOnce({stdout: 'running', stderr: '', exitCode: 0})
		await libvirt.ejectInstallMedia(machine)
		const targets = execaMock.mock.calls
			.filter(([, args]) => args?.includes('change-media'))
			.map(([, args]) => args?.[4])
		expect(targets).toEqual(['sda', 'sdb'])
	})

	test('detaches a SATA installer from its actual live target', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		const machine = definition({diskBus: 'sata', installMedia: 'media/install.iso'})
		execaMock
			.mockResolvedValueOnce({stdout: 'running', stderr: '', exitCode: 0})
			.mockResolvedValueOnce({stdout: '', stderr: '', exitCode: 0})

		await expect(libvirt.ejectInstallMedia(machine)).resolves.toBeUndefined()
		expect(execaMock.mock.calls[1]).toEqual([
			'virsh',
			expect.arrayContaining(['change-media', 'umbrel-machine-' + machine.id, 'sdb', '--eject', '--live']),
			{reject: false, timeout: 10_000},
		])
	})

	test('fails safely when libvirt cannot detach live media', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		const machine = definition({installMedia: 'media/install.iso'})
		execaMock
			.mockResolvedValueOnce({stdout: 'running', stderr: '', exitCode: 0})
			.mockResolvedValueOnce({stdout: '', stderr: 'device is busy', exitCode: 1})

		await expect(libvirt.ejectInstallMedia(machine)).rejects.toThrow(
			'[machine-install-media-eject-failed] device is busy',
		)
		expect(execaMock.mock.calls[1]).toEqual([
			'virsh',
			expect.arrayContaining(['change-media', 'umbrel-machine-' + machine.id, '--eject', '--live']),
			{reject: false, timeout: 10_000},
		])
	})
})

describe('disk resize safety', () => {
	test('reads the virtual capacity from the qcow2 header', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		execaMock.mockResolvedValueOnce({
			stdout: JSON.stringify({'virtual-size': 64 * 1_024 ** 3}),
			stderr: '',
			exitCode: 0,
		})

		await expect(libvirt.diskVirtualSizeBytes('/data/machines/test/disk.qcow2')).resolves.toBe(64 * 1_024 ** 3)
		// qemu-img runs sandboxed, and the disk is the only path it is given
		const [command, arguments_, options] = execaMock.mock.calls.at(-1)!
		expect(command).toBe('qemu-img')
		expect(arguments_).toEqual([
			'info',
			'-f',
			'qcow2',
			'--force-share',
			'--output=json',
			'/data/machines/test/disk.qcow2',
		])
		expect(sandboxes.at(-1)).toMatchObject({readablePaths: ['/data/machines/test/disk.qcow2'], writablePaths: []})
		expect(options).toEqual({reject: false})
	})

	test('grows a live disk through libvirt', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		const machine = definition({id: 'safe-resize'})
		execaMock
			.mockResolvedValueOnce({stdout: 'running', stderr: '', exitCode: 0})
			.mockResolvedValueOnce({stdout: '', stderr: '', exitCode: 0})

		await libvirt.resizeDisk(machine, '/data/machines/safe-resize/disk.qcow2', 64)

		expect(execaMock.mock.calls[1]).toEqual([
			'virsh',
			['--connect', 'qemu:///system', 'blockresize', 'umbrel-machine-safe-resize', 'vda', '64G'],
		])
	})
})

describe('live USB passthrough', () => {
	async function libvirtWithRuntime(id: string) {
		const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-machine-runtime-'))
		temporaryDirectories.push(root)
		const previousRoot = process.env.UMBREL_MACHINES_RUNTIME_DIR
		process.env.UMBREL_MACHINES_RUNTIME_DIR = root
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		if (previousRoot === undefined) delete process.env.UMBREL_MACHINES_RUNTIME_DIR
		else process.env.UMBREL_MACHINES_RUNTIME_DIR = previousRoot
		await fse.ensureDir(libvirt.runtimeDirectory(id))
		return libvirt
	}

	test('hotplugs and unplugs a device by its current host address', async () => {
		const libvirt = await libvirtWithRuntime('miner')
		const documents: string[] = []
		execaMock.mockImplementation(async (_command?: string, args?: string[]) => {
			documents.push(await fsp.readFile(args![4], 'utf8'))
			return {stdout: '', stderr: '', exitCode: 0}
		})

		await libvirt.attachUsbDevice('miner', {bus: 3, device: 7})
		await libvirt.detachUsbDevice('miner', {bus: 3, device: 2})

		expect(
			execaMock.mock.calls.map(([command, args, options]) => [command, args?.slice(2, 4), args?.[5], options]),
		).toEqual([
			['virsh', ['attach-device', 'umbrel-machine-miner'], '--live', {timeout: MACHINE_SHORT_CONTROL_TIMEOUT_MS}],
			['virsh', ['detach-device', 'umbrel-machine-miner'], '--live', {timeout: MACHINE_SHORT_CONTROL_TIMEOUT_MS}],
		])
		expect(documents).toEqual([
			"<hostdev mode='subsystem' type='usb'><source><address bus='3' device='7'/></source></hostdev>",
			"<hostdev mode='subsystem' type='usb'><source><address bus='3' device='2'/></source></hostdev>",
		])
		// The device XML is only needed for the duration of the command
		await expect(fsp.readdir(libvirt.runtimeDirectory('miner'))).resolves.toEqual([])
	})

	test('cleans up the device XML when libvirt refuses the device', async () => {
		const libvirt = await libvirtWithRuntime('miner')
		execaMock.mockRejectedValueOnce(new Error('USB device 003:007 is in use by driver QEMU, domain other'))

		await expect(libvirt.attachUsbDevice('miner', {bus: 3, device: 7})).rejects.toThrow('in use by driver QEMU')
		await expect(fsp.readdir(libvirt.runtimeDirectory('miner'))).resolves.toEqual([])
	})

	test('reads attached devices from the live domain and none from a stopped one', async () => {
		const libvirt = await libvirtWithRuntime('miner')
		execaMock
			.mockResolvedValueOnce({
				stdout:
					"<domain><devices><hostdev mode='subsystem' type='usb' managed='no'><source><address bus='3' device='2'/></source><alias name='hostdev0'/><address type='usb' bus='0' port='1'/></hostdev></devices></domain>",
				stderr: '',
				exitCode: 0,
			})
			.mockResolvedValueOnce({stdout: '', stderr: "error: failed to get domain 'umbrel-machine-miner'", exitCode: 1})

		await expect(libvirt.attachedUsbDevices('miner')).resolves.toEqual([{bus: 3, device: 2}])
		await expect(libvirt.attachedUsbDevices('miner')).resolves.toEqual([])
		expect(execaMock.mock.calls[0][1]).toEqual(['--connect', 'qemu:///system', 'dumpxml', 'umbrel-machine-miner'])
	})
})

describe('libvirt runtime cleanup', () => {
	test('removes runtime data after confirming failed unmounts are already detached', async () => {
		const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-machine-runtime-'))
		temporaryDirectories.push(root)
		const previousRoot = process.env.UMBREL_MACHINES_RUNTIME_DIR
		process.env.UMBREL_MACHINES_RUNTIME_DIR = root
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		if (previousRoot === undefined) delete process.env.UMBREL_MACHINES_RUNTIME_DIR
		else process.env.UMBREL_MACHINES_RUNTIME_DIR = previousRoot
		await fse.ensureDir(libvirt.storageDirectory('detached'))
		execaMock.mockImplementation(async (command?: string) =>
			command === 'umount' ? {stdout: '', stderr: 'not mounted', exitCode: 32} : {stdout: '', stderr: '', exitCode: 32},
		)

		await libvirt.cleanupRuntime('detached')

		await expect(fse.pathExists(libvirt.runtimeDirectory('detached'))).resolves.toBe(false)
	})

	test('removes runtime data when its mount paths do not exist', async () => {
		const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-machine-runtime-'))
		temporaryDirectories.push(root)
		const previousRoot = process.env.UMBREL_MACHINES_RUNTIME_DIR
		process.env.UMBREL_MACHINES_RUNTIME_DIR = root
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		if (previousRoot === undefined) delete process.env.UMBREL_MACHINES_RUNTIME_DIR
		else process.env.UMBREL_MACHINES_RUNTIME_DIR = previousRoot
		execaMock.mockImplementation(async (command?: string) => {
			if (command === 'mountpoint') throw new Error('mountpoint should not inspect a missing path')
			return {stdout: '', stderr: 'not mounted', exitCode: 32}
		})

		await expect(libvirt.cleanupRuntime('missing')).resolves.toBeUndefined()
	})

	test('preserves runtime data when a mount cannot be detached', async () => {
		const root = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-machine-runtime-'))
		temporaryDirectories.push(root)
		const previousRoot = process.env.UMBREL_MACHINES_RUNTIME_DIR
		process.env.UMBREL_MACHINES_RUNTIME_DIR = root
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		if (previousRoot === undefined) delete process.env.UMBREL_MACHINES_RUNTIME_DIR
		else process.env.UMBREL_MACHINES_RUNTIME_DIR = previousRoot
		await fse.ensureDir(libvirt.storageDirectory('mounted'))
		execaMock.mockImplementation(async (command?: string) =>
			command === 'umount'
				? {stdout: '', stderr: 'permission denied', exitCode: 32}
				: {stdout: '', stderr: '', exitCode: 0},
		)

		await expect(libvirt.cleanupRuntime('mounted')).rejects.toThrow('[machine-runtime-unmount-failed]')
		await expect(fse.pathExists(libvirt.runtimeDirectory('mounted'))).resolves.toBe(true)
	})
})

describe('backup control command timeouts', () => {
	test('bounds suspend, resume, and external snapshot creation', async () => {
		const libvirt = new Libvirt({
			logger: {createChildLogger: () => ({log: vi.fn(), error: vi.fn()})},
		} as unknown as Umbreld)
		const machine = definition({id: 'backup-timeout'})

		await libvirt.pause(machine.id)
		await libvirt.resume(machine.id)
		await libvirt.pivotToBackupOverlay(machine, '/data/machines/backup-timeout/operations/overlay.qcow2')
		const calls = execaMock.mock.calls as unknown as Array<[string, string[], Record<string, unknown>]>

		expect(calls.map(([, , options]) => options)).toEqual([
			{timeout: MACHINE_SHORT_CONTROL_TIMEOUT_MS},
			{reject: false, timeout: MACHINE_SHORT_CONTROL_TIMEOUT_MS},
			{timeout: MACHINE_SHORT_CONTROL_TIMEOUT_MS},
		])
		expect(calls[2][1]).toEqual(
			expect.arrayContaining(['snapshot-create-as', 'umbrel-machine-backup-timeout', '--atomic']),
		)
	})
})

describe('Windows 98 disk initialization', () => {
	test('creates one active FAT32 LBA partition after the 1 MiB alignment gap', () => {
		const diskSizeBytes = 16_000_000_000
		const mbr = buildWindows98Mbr(diskSizeBytes)
		const partition = 446

		expect(mbr).toHaveLength(512)
		expect(mbr[partition]).toBe(0x80)
		expect(mbr[partition + 4]).toBe(0x0c)
		expect(mbr.subarray(partition + 1, partition + 4)).toEqual(Buffer.from([0x20, 0x21, 0x00]))
		expect(mbr.subarray(partition + 5, partition + 8)).not.toEqual(Buffer.from([0xff, 0xff, 0xff]))
		expect(mbr.readUInt32LE(partition + 8)).toBe(2_048)
		expect(mbr.readUInt32LE(partition + 12)).toBe(Math.floor(diskSizeBytes / 512) - 2_048)
		expect(mbr.subarray(510)).toEqual(Buffer.from([0x55, 0xaa]))
	})

	test('rejects disks beyond the MBR sector-count limit', () => {
		expect(() => buildWindows98Mbr(3_000_000_000_000)).toThrow('[machine-windows-98-disk-size-unsupported]')
	})
})

describe('differencing VHDs', () => {
	const FIXED = 2
	const DYNAMIC = 3
	const DIFFERENCING = 4

	function vhdFooter(type: number) {
		const footer = Buffer.alloc(512)
		footer.write('conectix', 0, 'latin1')
		footer.writeUInt32BE(type, 60)
		return footer
	}

	async function check(contents: Buffer) {
		const directory = await fsp.mkdtemp(nodePath.join(os.tmpdir(), 'umbrel-vhd-'))
		try {
			const image = nodePath.join(directory, 'image.vhd')
			await fsp.writeFile(image, contents)
			await assertNotDifferencingVhd(image)
		} finally {
			await fsp.rm(directory, {recursive: true})
		}
	}

	const data = Buffer.alloc(4096, 1)

	test('accepts fixed and dynamic VHDs, and files with no footer', async () => {
		await check(Buffer.concat([data, vhdFooter(FIXED)]))
		await check(Buffer.concat([vhdFooter(DYNAMIC), data, vhdFooter(DYNAMIC)]))
		await check(data)
		await check(Buffer.alloc(0))
		await check(Buffer.from('conectix'))
	})

	test('refuses a VHD marked differencing at either end', async () => {
		const refused = '[machine-image-backing-chain-not-supported]'
		await expect(check(Buffer.concat([vhdFooter(DIFFERENCING), data, vhdFooter(DIFFERENCING)]))).rejects.toThrow(
			refused,
		)
		await expect(check(Buffer.concat([vhdFooter(DIFFERENCING), data, vhdFooter(DYNAMIC)]))).rejects.toThrow(refused)
		await expect(check(Buffer.concat([vhdFooter(DYNAMIC), data, vhdFooter(DIFFERENCING)]))).rejects.toThrow(refused)
		await expect(check(vhdFooter(DIFFERENCING))).rejects.toThrow(refused)
	})
})
