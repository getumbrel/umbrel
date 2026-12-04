import {describe, expect, test} from 'vitest'

import {endMergeFlight, openMergeStage, startMergeFlight} from './merge-flight'

// What a hook would read
const flying = async (start: () => Promise<void>) => {
	let landed = false
	const flight = start().then(() => void (landed = true))
	await Promise.resolve()
	return {landed: () => landed, flight}
}

describe('merge flight', () => {
	test('lands at once where there is no grid to show it', async () => {
		const {landed, flight} = await flying(() => startMergeFlight({into: 'anna', ids: ['unnamed']}))
		await flight
		expect(landed()).toBe(true)
	})

	test('is in the air until the grid says the faces have landed', async () => {
		const close = openMergeStage()
		const merge = {into: 'anna', ids: ['unnamed']}
		let landed = false
		const flight = startMergeFlight(merge).then(() => void (landed = true))
		await Promise.resolve()
		expect(landed).toBe(false)
		// Ending some other flight is not ending this one
		endMergeFlight({into: 'anna', ids: ['unnamed']})
		await Promise.resolve()
		expect(landed).toBe(false)
		close()
		await flight
		expect(landed).toBe(true)
	})

	test('lands a flight still in the air when another merge begins', async () => {
		const close = openMergeStage()
		let first = false
		let second = false
		const one = startMergeFlight({into: 'anna', ids: ['a']}).then(() => void (first = true))
		const two = startMergeFlight({into: 'ben', ids: ['b']}).then(() => void (second = true))
		await one
		expect(first).toBe(true)
		expect(second).toBe(false)
		close()
		await two
		expect(second).toBe(true)
	})
})
