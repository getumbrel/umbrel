import type Umbreld from '../../index.ts'

import InternalStorage from './internal-storage.ts'
import Raid from './raid.ts'
import UmbrelPro from './umbrel-pro.ts'
import Thunderbolt from './thunderbolt.ts'
import CpuThermostat from './cpu-thermostat.ts'

export default class Hardware {
	#umbreld: Umbreld
	logger: Umbreld['logger']
	internalStorage: InternalStorage
	raid: Raid
	umbrelPro: UmbrelPro
	thunderbolt: Thunderbolt
	cpuThermostat: CpuThermostat

	constructor(umbreld: Umbreld) {
		this.#umbreld = umbreld
		const {name} = this.constructor
		this.logger = umbreld.logger.createChildLogger(name.toLowerCase())

		this.internalStorage = new InternalStorage(umbreld)
		this.raid = new Raid(umbreld)
		this.umbrelPro = new UmbrelPro(umbreld)
		this.thunderbolt = new Thunderbolt(umbreld)
		this.cpuThermostat = new CpuThermostat(umbreld)
	}

	async start() {
		this.logger.log('Starting hardware')

		// Start submodules
		await Promise.all([
			this.internalStorage.start().catch((error) => this.logger.error('Failed to start internal storage', error)),
			this.raid.start().catch((error) => this.logger.error('Failed to start RAID', error)),
			this.umbrelPro.start().catch((error) => this.logger.error('Failed to start Umbrel Pro', error)),
			this.thunderbolt.start().catch((error) => this.logger.error('Failed to start Thunderbolt monitor', error)),
			this.cpuThermostat.start().catch((error) => this.logger.error('Failed to start CPU thermostat', error)),
		])
	}

	async stop() {
		this.logger.log('Stopping hardware')

		// Stop submodules
		await Promise.all([
			this.internalStorage.stop().catch((error) => this.logger.error('Failed to stop internal storage', error)),
			this.raid.stop().catch((error) => this.logger.error('Failed to stop RAID', error)),
			this.umbrelPro.stop().catch((error) => this.logger.error('Failed to stop Umbrel Pro', error)),
			this.thunderbolt.stop().catch((error) => this.logger.error('Failed to stop Thunderbolt monitor', error)),
			this.cpuThermostat.stop().catch((error) => this.logger.error('Failed to stop CPU thermostat', error)),
		])
	}
}
