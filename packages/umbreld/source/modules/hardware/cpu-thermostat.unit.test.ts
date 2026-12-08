import os from 'node:os'
import nodePath from 'node:path'

import fse from 'fs-extra'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import CpuThermostat, {nextPowerLimit} from './cpu-thermostat.ts'

const WATT = 1_000_000

let directory: string
let powerLimitPath: string
let hwmonPath: string
let defaultLimitPath: string
let logger: {log: ReturnType<typeof vi.fn>; error: ReturnType<typeof vi.fn>}
// What umbreld's settings store holds
let settings: Record<string, unknown>
const TARGET_SETTING = 'cpuThermostat.targetCelsius'

const limitFile = () => nodePath.join(powerLimitPath, 'constraint_0_power_limit_uw')
const limit = async () => Number(await fse.readFile(limitFile(), 'utf8'))
const setTemperature = (celsius: number) =>
	fse.writeFile(nodePath.join(hwmonPath, 'hwmon1', 'temp1_input'), `${celsius * 1000}\n`)

// Ticks are made by hand unless a test gives an interval, so the timer is set to never fire
function createThermostat({intervalMs = 2 ** 30} = {}) {
	const store = {
		get: async (path: string) => settings[path],
		set: async (path: string, value: unknown) => {
			settings[path] = value
		},
		delete: async (path: string) => {
			delete settings[path]
		},
	}
	const umbreld = {logger: {createChildLogger: () => logger}, store} as unknown as Umbreld
	return new CpuThermostat(umbreld, {powerLimitPath, hwmonPath, defaultLimitPath, intervalMs})
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms))

async function tick(thermostat: CpuThermostat, times: number) {
	for (let i = 0; i < times; i++) await thermostat.tick()
}

beforeEach(async () => {
	directory = await fse.mkdtemp(nodePath.join(os.tmpdir(), 'cpu-thermostat-'))
	powerLimitPath = nodePath.join(directory, 'intel-rapl:0')
	hwmonPath = nodePath.join(directory, 'hwmon')
	defaultLimitPath = nodePath.join(directory, 'default-limit')
	logger = {log: vi.fn(), error: vi.fn()}
	settings = {}
	// The CPU package's sustained limit, as the kernel presents it
	await fse.outputFile(nodePath.join(powerLimitPath, 'name'), 'package-0\n')
	await fse.outputFile(nodePath.join(powerLimitPath, 'enabled'), '1\n')
	await fse.outputFile(nodePath.join(powerLimitPath, 'constraint_0_name'), 'long_term\n')
	await fse.writeFile(limitFile(), `${25 * WATT}\n`)
	// A sensor that is not the CPU's, then the CPU's
	await fse.outputFile(nodePath.join(hwmonPath, 'hwmon0', 'name'), 'nvme\n')
	await fse.outputFile(nodePath.join(hwmonPath, 'hwmon0', 'temp1_input'), '95000\n')
	await fse.outputFile(nodePath.join(hwmonPath, 'hwmon1', 'name'), 'coretemp\n')
	await fse.outputFile(nodePath.join(hwmonPath, 'hwmon1', 'temp1_label'), 'Package id 0\n')
	await setTemperature(45)
})

afterEach(async () => {
	vi.restoreAllMocks()
	await fse.remove(directory)
})

describe('nextPowerLimit', () => {
	test('lowers the limit by more the hotter the CPU is', () => {
		expect(nextPowerLimit(25 * WATT, 86, 25 * WATT)).toBe(24_950_000)
		expect(nextPowerLimit(25 * WATT, 100, 25 * WATT)).toBe(24_250_000)
	})

	test('raises the limit again when the CPU is cooler than the target, ten times more slowly', () => {
		expect(nextPowerLimit(20 * WATT, 95, 25 * WATT)).toBe(19_500_000)
		expect(nextPowerLimit(20 * WATT, 75, 25 * WATT)).toBe(20_050_000)
	})

	test('leaves the limit alone at the target', () => {
		expect(nextPowerLimit(20 * WATT, 85, 25 * WATT)).toBe(20 * WATT)
	})

	test('keeps between half the default limit and the default limit', () => {
		expect(nextPowerLimit(12.6 * WATT, 100, 25 * WATT)).toBe(12.5 * WATT)
		expect(nextPowerLimit(24.9 * WATT, 40, 25 * WATT)).toBe(25 * WATT)
	})

	test('works from the target it is given', () => {
		expect(nextPowerLimit(20 * WATT, 80, 25 * WATT, 70)).toBe(19_500_000)
		expect(nextPowerLimit(20 * WATT, 70, 25 * WATT, 70)).toBe(20 * WATT)
	})
})

describe('CpuThermostat', () => {
	test('leaves a cool CPU at its default limit', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await tick(thermostat, 10)
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('lowers the limit while the CPU is hotter than the target, down to half and no further', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(95)

		await thermostat.tick()
		expect(await limit()).toBe(24.5 * WATT)
		await thermostat.tick()
		expect(await limit()).toBe(24 * WATT)

		await tick(thermostat, 30)
		expect(await limit()).toBe(12.5 * WATT)
		await thermostat.stop()
	})

	test('raises the limit back to the default, slowly, once the CPU has cooled', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await tick(thermostat, 4)
		expect(await limit()).toBe(22 * WATT)

		await setTemperature(45)
		await thermostat.tick()
		expect(await limit()).toBe(22_200_000)
		await tick(thermostat, 13)
		expect(await limit()).toBe(24_800_000)
		await tick(thermostat, 5)
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('puts the default limit back when it stops', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await tick(thermostat, 2)
		expect(await limit()).toBe(23.5 * WATT)

		await thermostat.stop()
		expect(await limit()).toBe(25 * WATT)
	})

	test('goes back to the original limit after one that never got to stop', async () => {
		const killed = createThermostat()
		await killed.start()
		await setTemperature(100)
		await tick(killed, 2)
		expect(await limit()).toBe(23.5 * WATT)

		// The next one finds the limit lowered, and knows what it was before
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(40)
		await tick(thermostat, 10)
		expect(await limit()).toBe(25 * WATT)

		await setTemperature(100)
		await tick(thermostat, 30)
		expect(await limit()).toBe(12.5 * WATT)
		await thermostat.stop()
		expect(await limit()).toBe(25 * WATT)
	})

	test('does nothing on a device without the power limit', async () => {
		await fse.remove(powerLimitPath)
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await thermostat.tick()
		await thermostat.stop()
		expect(await fse.pathExists(defaultLimitPath)).toBe(false)
		expect(logger.log).not.toHaveBeenCalled()
	})

	test('does nothing on a device whose CPU reports no package temperature', async () => {
		await fse.remove(nodePath.join(hwmonPath, 'hwmon1'))
		const thermostat = createThermostat()
		await thermostat.start()
		await thermostat.tick()
		await thermostat.stop()
		expect(await limit()).toBe(25 * WATT)
		expect(await fse.pathExists(defaultLimitPath)).toBe(false)
	})

	test('says so once, and no more, when the limit stops taking changes', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		// Stands in for a limit that stops taking writes
		await fse.remove(limitFile())
		await fse.ensureDir(limitFile())
		await tick(thermostat, 9)
		expect(logger.error).not.toHaveBeenCalled()
		await thermostat.tick()
		expect(logger.error).toHaveBeenCalledTimes(1)

		await tick(thermostat, 30)
		expect(logger.error).toHaveBeenCalledTimes(1)
		await thermostat.stop()
	})

	test('carries on after the temperature cannot be read for a moment', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await tick(thermostat, 4)
		expect(await limit()).toBe(22 * WATT)

		const input = nodePath.join(hwmonPath, 'hwmon1', 'temp1_input')
		await fse.writeFile(input, '\n')
		await tick(thermostat, 9)
		expect(await limit()).toBe(22 * WATT)

		await setTemperature(100)
		await tick(thermostat, 2)
		expect(await limit()).toBe(20.5 * WATT)
		expect(logger.error).not.toHaveBeenCalled()
		await thermostat.stop()
	})

	test('gives the limit back while the temperature cannot be read, and cools again once it can', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await tick(thermostat, 4)
		expect(await limit()).toBe(22 * WATT)

		await fse.remove(nodePath.join(hwmonPath, 'hwmon1', 'temp1_input'))
		await tick(thermostat, 9)
		expect(await limit()).toBe(22 * WATT)
		await thermostat.tick()
		expect(await limit()).toBe(25 * WATT)
		expect(logger.error).toHaveBeenCalledTimes(1)

		// It stays given back, without saying so again
		await tick(thermostat, 30)
		expect(await limit()).toBe(25 * WATT)
		expect(logger.error).toHaveBeenCalledTimes(1)

		await setTemperature(100)
		await tick(thermostat, 2)
		expect(await limit()).toBe(23.5 * WATT)
		await thermostat.stop()
		expect(await limit()).toBe(25 * WATT)
	})

	test('does nothing on a device whose limit cannot be set', async () => {
		// Stands in for a limit that firmware has locked: it can be read but not written
		const writeFile = fse.writeFile.bind(fse)
		const write = vi.spyOn(fse, 'writeFile').mockImplementation((async (path: string, ...rest: unknown[]) => {
			if (path === limitFile()) throw new Error('EACCES')
			return (writeFile as (...args: unknown[]) => Promise<void>)(path, ...rest)
		}) as never)
		const read = vi.spyOn(fse, 'readFile')

		const thermostat = createThermostat()
		await thermostat.start()
		expect(await fse.pathExists(defaultLimitPath)).toBe(false)
		expect(logger.log).toHaveBeenCalledTimes(1)
		expect(logger.error).not.toHaveBeenCalled()

		// The temperature is not read again, and nothing more is written
		read.mockClear()
		write.mockClear()
		await setTemperature(100)
		await tick(thermostat, 3)
		await thermostat.stop()
		expect(read).not.toHaveBeenCalled()
		expect(write).toHaveBeenCalledTimes(1)
		expect(await limit()).toBe(25 * WATT)
	})

	test('cools to a target set while running, and keeps it for the next start', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		expect(thermostat.getTarget()).toBe(85)

		// 80°C is under the default target and over the new one
		await setTemperature(80)
		await tick(thermostat, 2)
		expect(await limit()).toBe(25 * WATT)
		expect(await thermostat.setTarget(70)).toBe(70)
		await tick(thermostat, 2)
		expect(await limit()).toBe(24 * WATT)
		await thermostat.stop()

		const next = createThermostat()
		await next.start()
		expect(next.getTarget()).toBe(70)
		await tick(next, 2)
		expect(await limit()).toBe(24 * WATT)
		await next.stop()
	})

	test('gives the limit back and stops watching when it is turned off, until it is turned on again', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await setTemperature(100)
		await tick(thermostat, 4)
		expect(await limit()).toBe(22 * WATT)

		expect(await thermostat.setTarget(null)).toBe(null)
		expect(await limit()).toBe(25 * WATT)
		const read = vi.spyOn(fse, 'readFile')
		await tick(thermostat, 3)
		expect(read).not.toHaveBeenCalled()
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()

		// Still off after a restart
		const next = createThermostat()
		await next.start()
		expect(next.getTarget()).toBe(null)
		await tick(next, 3)
		expect(await limit()).toBe(25 * WATT)

		await next.setTarget(85)
		await tick(next, 2)
		expect(await limit()).toBe(23.5 * WATT)
		await next.stop()
		expect(await limit()).toBe(25 * WATT)
	})

	test('gives back a limit that was left lowered when it starts turned off', async () => {
		const killed = createThermostat()
		await killed.start()
		await setTemperature(100)
		await tick(killed, 2)
		expect(await limit()).toBe(23.5 * WATT)

		settings[TARGET_SETTING] = false
		const thermostat = createThermostat()
		await thermostat.start()
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('has no target to read or change on a device without the power limit', async () => {
		await fse.remove(powerLimitPath)
		const thermostat = createThermostat()
		await thermostat.start()
		expect(() => thermostat.getTarget()).toThrow('cannot be set on this device')
		await expect(thermostat.setTarget(70)).rejects.toThrow('cannot be set on this device')
		expect(settings).toEqual({})
		await thermostat.stop()
	})

	test('watches the temperature by itself, and not after it is stopped', async () => {
		await setTemperature(100)
		const thermostat = createThermostat({intervalMs: 5})
		await thermostat.start()
		await vi.waitFor(async () => expect(await limit()).toBeLessThan(24 * WATT))

		await thermostat.stop()
		expect(await limit()).toBe(25 * WATT)
		await sleep(50)
		expect(await limit()).toBe(25 * WATT)

		// A change of target after it has stopped is kept but does not set it going again
		await thermostat.setTarget(70)
		expect(settings[TARGET_SETTING]).toBe(70)
		await sleep(50)
		await thermostat.tick()
		expect(await limit()).toBe(25 * WATT)
	})

	test('stops watching while it is turned off', async () => {
		await setTemperature(100)
		const thermostat = createThermostat({intervalMs: 5})
		await thermostat.start()
		await vi.waitFor(async () => expect(await limit()).toBeLessThan(24 * WATT))

		await thermostat.setTarget(null)
		const read = vi.spyOn(fse, 'readFile')
		await sleep(50)
		expect(read).not.toHaveBeenCalled()
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('a stop asked for while it is starting still leaves it stopped', async () => {
		await setTemperature(100)
		const thermostat = createThermostat({intervalMs: 5})
		const started = thermostat.start()
		const stopped = thermostat.stop()
		await Promise.all([started, stopped])
		await sleep(50)
		expect(await limit()).toBe(25 * WATT)
	})

	test("does nothing when the limit is not the CPU package's sustained limit, or is not in force", async () => {
		for (const [file, content] of [
			['name', 'psys\n'],
			['constraint_0_name', 'short_term\n'],
			['enabled', '0\n'],
		]) {
			await fse.writeFile(nodePath.join(powerLimitPath, file), content)
			const thermostat = createThermostat()
			await thermostat.start()
			await setTemperature(100)
			await tick(thermostat, 3)
			await thermostat.stop()
			expect(await limit()).toBe(25 * WATT)
			expect(await fse.pathExists(defaultLimitPath)).toBe(false)
			expect(() => thermostat.getTarget()).toThrow('cannot be set on this device')
			await fse.writeFile(nodePath.join(powerLimitPath, 'name'), 'package-0\n')
			await fse.writeFile(nodePath.join(powerLimitPath, 'constraint_0_name'), 'long_term\n')
			await fse.writeFile(nodePath.join(powerLimitPath, 'enabled'), '1\n')
		}
	})

	test('goes by the temperature of the package the limit belongs to', async () => {
		// A second CPU, listed first and hot, whose limit this is not
		await fse.outputFile(nodePath.join(hwmonPath, 'hwmon0', 'name'), 'coretemp\n')
		await fse.outputFile(nodePath.join(hwmonPath, 'hwmon0', 'temp1_label'), 'Package id 1\n')
		await fse.outputFile(nodePath.join(hwmonPath, 'hwmon0', 'temp1_input'), '100000\n')
		const thermostat = createThermostat()
		await thermostat.start()
		await tick(thermostat, 3)
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('does nothing when the package temperature has a label but cannot be read', async () => {
		await fse.remove(nodePath.join(hwmonPath, 'hwmon1', 'temp1_input'))
		const thermostat = createThermostat()
		await thermostat.start()
		expect(await fse.pathExists(defaultLimitPath)).toBe(false)
		expect(() => thermostat.getTarget()).toThrow('cannot be set on this device')
		await thermostat.stop()
	})

	test('gives back a limit that was left lowered even when the temperature has since gone', async () => {
		const killed = createThermostat()
		await killed.start()
		await setTemperature(100)
		await tick(killed, 4)
		expect(await limit()).toBe(22 * WATT)

		await fse.remove(nodePath.join(hwmonPath, 'hwmon1'))
		const thermostat = createThermostat()
		await thermostat.start()
		expect(await limit()).toBe(25 * WATT)
		await thermostat.stop()
	})

	test('does not write the record of the original limit again once it exists', async () => {
		const first = createThermostat()
		await first.start()
		await first.stop()
		const before = (await fse.stat(defaultLimitPath)).ino

		const second = createThermostat()
		await second.start()
		await second.stop()
		expect((await fse.stat(defaultLimitPath)).ino).toBe(before)
		expect(await fse.readFile(defaultLimitPath, 'utf8')).toBe(`${25 * WATT}\n`)
	})

	test('refuses to start from a record of the original limit that is not a number', async () => {
		// A limit left lowered, and a record that can't be trusted to say what it was
		await fse.writeFile(limitFile(), `${15 * WATT}\n`)
		for (const content of ['', '25W\n', '0\n']) {
			await fse.writeFile(defaultLimitPath, content)
			const thermostat = createThermostat()
			await expect(thermostat.start()).rejects.toThrow()
			await setTemperature(100)
			await tick(thermostat, 3)
			expect(await limit()).toBe(15 * WATT)
			await thermostat.stop()
		}
	})

	test('ignores a saved target that is not one it would accept', async () => {
		for (const saved of [true, 'hot', 1, 72.5, 250, null]) {
			settings[TARGET_SETTING] = saved
			const thermostat = createThermostat()
			await thermostat.start()
			expect(thermostat.getTarget()).toBe(85)
			await thermostat.stop()
		}
	})

	test('forgets a target that was set and goes back to the built-in one', async () => {
		const thermostat = createThermostat()
		await thermostat.start()
		await thermostat.setTarget(null)
		expect(settings[TARGET_SETTING]).toBe(false)

		expect(await thermostat.resetTarget()).toBe(85)
		expect(settings).toEqual({})
		await setTemperature(100)
		await tick(thermostat, 2)
		expect(await limit()).toBe(23.5 * WATT)
		await thermostat.stop()

		const next = createThermostat()
		await next.start()
		expect(next.getTarget()).toBe(85)
		await next.stop()
	})

	test('says the limit in watts without a long tail of decimals', async () => {
		await fse.writeFile(limitFile(), '3999744\n')
		const thermostat = createThermostat()
		await thermostat.start()
		expect(logger.log).toHaveBeenCalledWith(
			'Cooling the CPU when it passes 85°C by lowering its 4 W power limit, to no less than 2 W',
		)
		await thermostat.stop()
	})
})
