import {describe, test, expect} from 'vitest'

import {parseSmartData} from './internal-storage.ts'

// A VM test covers a real SSD over its temperature threshold. These cover the warnings that
// can't be raised on an emulated SSD and that must still report it as unhealthy.

// What smartctl 7.4 prints for an NVMe drive with the given critical warning bits: it fails the
// drive when any of them is set
const nvme = (criticalWarning: number, temperature = 40) => ({
	smart_status: {passed: criticalWarning === 0, nvme: {value: criticalWarning}},
	nvme_smart_health_information_log: {critical_warning: criticalWarning, temperature, percentage_used: 3},
	temperature: {current: temperature},
})

describe('parseSmartData', () => {
	test('an NVMe drive that is only over its temperature threshold is healthy', () => {
		expect(parseSmartData(nvme(0x02, 89))).toEqual({temperature: 89, lifetimeUsed: 3, smartStatus: 'healthy'})
	})

	test.each([
		['spare below threshold', 0x01],
		['reliability degraded', 0x04],
		['media read only', 0x08],
		['volatile memory backup failed', 0x10],
		['persistent memory region unreliable', 0x20],
		['a bit we do not know', 0x40],
	])('an NVMe drive with %s is unhealthy', (_, criticalWarning) => {
		expect(parseSmartData(nvme(criticalWarning)).smartStatus).toBe('unhealthy')
	})

	test('an NVMe drive that is too hot and has another warning is unhealthy', () => {
		expect(parseSmartData(nvme(0x02 | 0x01, 89)).smartStatus).toBe('unhealthy')
	})

	test('a drive without NVMe warning bits goes by the overall result', () => {
		expect(parseSmartData({smart_status: {passed: true}, temperature: {current: 35}})).toEqual({
			temperature: 35,
			lifetimeUsed: undefined,
			smartStatus: 'healthy',
		})
		expect(parseSmartData({smart_status: {passed: false}}).smartStatus).toBe('unhealthy')
	})

	test('a drive that reports no health result is healthy', () => {
		expect(parseSmartData({})).toEqual({temperature: undefined, lifetimeUsed: undefined, smartStatus: 'healthy'})
	})
})
