import nodePath from 'node:path'

import fse from 'fs-extra'

import type Umbreld from '../../index.ts'

// Cools an Intel CPU that gets hotter than its target temperature, which is where
// small devices get loud: their fans follow the CPU temperature. Left alone,
// the CPU runs flat out until its own limit (100°C on most), however long the
// work lasts.
//
// The CPU is cooled by lowering its sustained power limit (PL1), which it
// then keeps to by itself by running slower. Measured on two NAS devices
// indexing photos, this is the setting that decides the temperature: the
// burst limit (PL2) made no difference, and keeping work off the GPU or the
// performance cores, or rationing its CPU time, cost far more speed for less
// cooling. The limit that holds a given temperature differs per device, which
// is why it is found by watching the temperature and not set to a number.
//
// The limit is the whole CPU's, so everything on the device slows down while
// it is lowered. It is never lowered past FLOOR of what the device came with:
// a device that is still too hot then (in a hot room, or with a blocked fan)
// is left to the CPU's own limit and not slowed to a crawl.

const DEFAULT_TARGET_CELSIUS = 85
export const MIN_TARGET_CELSIUS = 40
export const MAX_TARGET_CELSIUS = 100
const FLOOR = 0.5
const INTERVAL_MS = 500
// How far the limit moves each interval: down per degree the CPU is over the
// target, and back up per degree it is under. Work comes in bursts, so the
// temperature swings by tens of degrees within a second. Giving the limit back
// ten times more slowly than it is taken away is what lets it settle at a
// level through those swings: at equal rates a second's pause in the work put
// the whole limit back, and it spent the time swinging between full and half.
// The CPU then averages a few degrees under the target, not on it. Each
// reading is acted on as it comes: averaging them first reacted too late.
const LOWER_WATTS_PER_DEGREE = 0.05
const RAISE_WATTS_PER_DEGREE = 0.005
// A reading can fail for a moment. After this many in a row there is nothing
// to go on, and the limit is given back until readings return.
const MAX_FAILURES = 10

// The first CPU package's limits. Devices with two CPUs are not handled.
const POWER_LIMIT_PATH = '/sys/class/powercap/intel-rapl:0'
const HWMON_PATH = '/sys/class/hwmon'
// What the limit was before it was first changed. The firmware sets the limit
// again at boot and /run is emptied then, so this lasts exactly as long as a
// lowered limit can: an umbreld that starts after one that was killed still
// knows what to go back to.
const DEFAULT_LIMIT_PATH = '/run/umbrel-cpu-power-limit'

type CpuThermostatOptions = {
	powerLimitPath?: string
	hwmonPath?: string
	defaultLimitPath?: string
	intervalMs?: number
}

const readText = async (path: string) => (await fse.readFile(path, 'utf8')).trim()

const readNumber = async (path: string) => {
	const text = await readText(path)
	if (!/^-?\d+$/.test(text)) throw new Error(`No whole number in ${path}`)
	return Number(text)
}

const isTarget = (value: unknown): value is number =>
	Number.isInteger(value) && (value as number) >= MIN_TARGET_CELSIUS && (value as number) <= MAX_TARGET_CELSIUS

// The limit to set, in microwatts, given the one in force and the temperature
export function nextPowerLimit(limit: number, celsius: number, defaultLimit: number, target = DEFAULT_TARGET_CELSIUS) {
	const wattsPerDegree = celsius > target ? LOWER_WATTS_PER_DEGREE : RAISE_WATTS_PER_DEGREE
	const next = limit + (target - celsius) * wattsPerDegree * 1_000_000
	return Math.round(Math.min(defaultLimit, Math.max(defaultLimit * FLOOR, next)))
}

export default class CpuThermostat {
	#umbreld: Umbreld
	logger: Umbreld['logger']
	#zonePath: string
	#limitPath: string
	#hwmonPath: string
	#defaultLimitPath: string
	#intervalMs: number
	#temperaturePath?: string
	#defaultLimit?: number
	// The limit in force. Unset on a device whose limit can't be set: nothing is watched there.
	#limit?: number
	// null when the thermostat has been turned off
	#target: number | null = DEFAULT_TARGET_CELSIUS
	#interval?: NodeJS.Timeout
	#ticking?: Promise<void>
	#failures = 0
	#stopped = false
	#lastInOrder: Promise<unknown> = Promise.resolve()

	constructor(umbreld: Umbreld, options: CpuThermostatOptions = {}) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(`hardware:${name.toLowerCase()}`)
		this.#zonePath = options.powerLimitPath ?? POWER_LIMIT_PATH
		this.#limitPath = nodePath.join(this.#zonePath, 'constraint_0_power_limit_uw')
		this.#hwmonPath = options.hwmonPath ?? HWMON_PATH
		this.#defaultLimitPath = options.defaultLimitPath ?? DEFAULT_LIMIT_PATH
		this.#intervalMs = options.intervalMs ?? INTERVAL_MS
	}

	// Starting, stopping and changing the target each take several steps. They
	// run one at a time, in the order they were asked for.
	#inOrder<T>(task: () => Promise<T>) {
		const result = this.#lastInOrder.then(task)
		this.#lastInOrder = result.catch(() => {})
		return result
	}

	// Which CPU package the limit belongs to, if it is the package's sustained
	// limit and the CPU is keeping to it. Only Intel CPUs have this limit, and
	// not in a virtual machine.
	async #findPackage() {
		const read = (file: string) => readText(nodePath.join(this.#zonePath, file)).catch(() => '')
		const packageId = (await read('name')).match(/^package-(\d+)$/)?.[1]
		if (packageId === undefined) return
		if ((await read('constraint_0_name')) !== 'long_term' || (await read('enabled')) !== '1') return
		return packageId
	}

	// The temperature of that whole package, as its own sensors report it
	async #findTemperaturePath(packageId: string) {
		for (const entry of await fse.readdir(this.#hwmonPath).catch(() => [] as string[])) {
			const path = nodePath.join(this.#hwmonPath, entry)
			const read = (file: string) => readText(nodePath.join(path, file)).catch(() => '')
			if ((await read('name')) !== 'coretemp') continue
			if ((await read('temp1_label')) !== `Package id ${packageId}`) continue
			const temperaturePath = nodePath.join(path, 'temp1_input')
			// A label is not enough: it has to give a reading
			try {
				await readNumber(temperaturePath)
				return temperaturePath
			} catch {}
		}
	}

	// The limit recorded by this or an earlier umbreld before it first changed it
	async #readDefaultLimit() {
		if (!(await fse.pathExists(this.#defaultLimitPath))) return
		const limit = await readNumber(this.#defaultLimitPath)
		if (limit <= 0) throw new Error(`No power limit in ${this.#defaultLimitPath}`)
		return limit
	}

	async start() {
		return this.#inOrder(async () => {
			this.#stopped = false
			const target = await this.#umbreld.store.get('cpuThermostat.targetCelsius')
			if (target === false) this.#target = null
			else if (isTarget(target)) this.#target = target

			const packageId = await this.#findPackage()
			if (packageId === undefined) return

			// Firmware can lock the limit. Writing back the value it already has
			// changes nothing and shows whether it can be set. Where it can't, the
			// temperature is of no use here and is not watched.
			const limit = await readNumber(this.#limitPath).catch(() => 0)
			if (limit <= 0) return
			try {
				await fse.writeFile(this.#limitPath, String(limit))
			} catch {
				this.logger.log('The CPU power limit cannot be set on this device')
				return
			}

			const recordedLimit = await this.#readDefaultLimit()
			const temperaturePath = await this.#findTemperaturePath(packageId)
			if (!temperaturePath) {
				// Nothing to go on. A limit an earlier umbreld left lowered is still given back.
				if (recordedLimit !== undefined && recordedLimit !== limit) {
					await fse.writeFile(this.#limitPath, String(recordedLimit))
				}
				return
			}

			if (recordedLimit === undefined) {
				// Written whole or not at all, so it can never hold part of a number
				await fse.writeFile(`${this.#defaultLimitPath}.new`, `${limit}\n`)
				await fse.rename(`${this.#defaultLimitPath}.new`, this.#defaultLimitPath)
			}
			this.#defaultLimit = recordedLimit ?? limit
			this.#temperaturePath = temperaturePath
			this.#limit = limit
			await this.#apply()
		})
	}

	// Starts watching the temperature, or stops and gives the limit back, to match the target
	async #apply() {
		clearInterval(this.#interval)
		await this.#ticking
		if (this.#limit === undefined) return

		if (this.#target === null) {
			await this.#restore()
			this.logger.log('Not cooling the CPU: the thermostat is turned off')
			return
		}
		if (this.#stopped) return

		const watts = (microwatts: number) => Number((microwatts / 1_000_000).toFixed(2))
		this.logger.log(
			`Cooling the CPU when it passes ${this.#target}°C by lowering its ${watts(this.#defaultLimit!)} W power limit, to no less than ${watts(this.#defaultLimit! * FLOOR)} W`,
		)
		this.#failures = 0
		this.#interval = setInterval(() => void this.tick(), this.#intervalMs)
	}

	async #restore() {
		if (this.#limit === undefined || this.#limit === this.#defaultLimit) return
		await fse.writeFile(this.#limitPath, String(this.#defaultLimit))
		this.#limit = this.#defaultLimit
	}

	// Reads the temperature once and moves the limit if it calls for it. One at a time.
	async tick() {
		this.#ticking ??= this.#tick().finally(() => (this.#ticking = undefined))
		return this.#ticking
	}

	async #tick() {
		const target = this.#target
		if (this.#limit === undefined || target === null || this.#stopped) return
		try {
			const celsius = (await readNumber(this.#temperaturePath!)) / 1000
			const limit = nextPowerLimit(this.#limit, celsius, this.#defaultLimit!, target)
			if (limit !== this.#limit) {
				await fse.writeFile(this.#limitPath, String(limit))
				this.#limit = limit
			}
			this.#failures = 0
		} catch (error) {
			if (++this.#failures !== MAX_FAILURES) return
			// The limit is given back if it can be, so that it is never left lowered
			// with nothing to go on. Cooling carries on if readings return.
			this.logger.error('Failed to read the CPU temperature or set its power limit, giving the limit back', error)
			await this.#restore().catch(() => {})
		}
	}

	// There is no target to read or change where the limit can't be set
	#requireLimit() {
		if (this.#limit === undefined) throw new Error('The CPU power limit cannot be set on this device')
	}

	getTarget() {
		this.#requireLimit()
		return this.#target
	}

	// Changes the temperature the CPU is cooled to, or turns the thermostat off
	// with null. It takes effect at once and is kept across restarts. There is
	// no setting for this in the UI: it is here for debugging.
	async setTarget(celsius: number | null) {
		return this.#inOrder(async () => {
			this.#requireLimit()
			await this.#umbreld.store.set('cpuThermostat.targetCelsius', celsius ?? false)
			this.#target = celsius
			await this.#apply()
			return celsius
		})
	}

	// Goes back to the built-in target, and to following it if it changes
	async resetTarget() {
		return this.#inOrder(async () => {
			this.#requireLimit()
			await this.#umbreld.store.delete('cpuThermostat.targetCelsius')
			this.#target = DEFAULT_TARGET_CELSIUS
			await this.#apply()
			return this.#target
		})
	}

	async stop() {
		return this.#inOrder(async () => {
			this.#stopped = true
			clearInterval(this.#interval)
			await this.#ticking
			await this.#restore()
		})
	}
}
