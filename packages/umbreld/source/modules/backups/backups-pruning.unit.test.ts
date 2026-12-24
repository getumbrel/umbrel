import {describe, expect, test} from 'vitest'

import {hasKnownVolume, pruneTargetBytes, pruneTriggerBytes, snapshotsToDeleteInWave} from './backups.ts'

const gib = 1024 ** 3

describe('hasKnownVolume()', () => {
	test('accepts a backup location that reports its free space', () => {
		expect(hasKnownVolume({capacity: 100 * gib, available: 50 * gib})).toBe(true)
	})

	test.each([
		{capacity: 0, available: 0},
		{capacity: 100 * gib, available: 200 * gib},
		{capacity: 100 * gib, available: -1},
		{capacity: Number.NaN, available: 50 * gib},
	])('rejects a volume that cannot be trusted: %o', (volume) => {
		expect(hasKnownVolume(volume)).toBe(false)
	})
})

describe('prune thresholds', () => {
	test('use a minimum on a small destination', () => {
		expect(pruneTriggerBytes(1 * gib)).toBe(5 * gib)
		expect(pruneTargetBytes(1 * gib)).toBe(10 * gib)
	})

	test('scale with a large destination', () => {
		expect(pruneTriggerBytes(1000 * gib)).toBe(50 * gib)
		expect(pruneTargetBytes(1000 * gib)).toBe(100 * gib)
	})

	test('leave room between trigger and target so backups do not prune on every run', () => {
		for (const capacity of [1, 20, 100, 500, 1000, 10_000]) {
			expect(pruneTargetBytes(capacity * gib)).toBeGreaterThan(pruneTriggerBytes(capacity * gib))
		}
	})
})

describe('snapshotsToDeleteInWave()', () => {
	const snapshots = [{size: 1 * gib}, {size: 1 * gib}, {size: 1 * gib}, {size: 1 * gib}]

	test('removes only the oldest backups it needs', () => {
		expect(snapshotsToDeleteInWave(snapshots, 0.5 * gib)).toBe(1)
		expect(snapshotsToDeleteInWave(snapshots, 2 * gib)).toBe(2)
	})

	test('never removes the newest backup', () => {
		const count = snapshotsToDeleteInWave(snapshots, 100 * gib)
		expect(count).toBeLessThan(snapshots.length)
		expect(snapshotsToDeleteInWave([{size: 1 * gib}], 100 * gib)).toBe(0)
		expect(snapshotsToDeleteInWave([], 100 * gib)).toBe(0)
	})

	test('removes at most half of the backups it could, so a bad estimate cannot wipe the history', () => {
		const many = Array.from({length: 10}, () => ({size: 1 * gib}))
		expect(snapshotsToDeleteInWave(many, 100 * gib)).toBe(5)
	})

	test('removes one when there is only one it may remove', () => {
		expect(snapshotsToDeleteInWave([{size: 1 * gib}, {size: 1 * gib}], 100 * gib)).toBe(1)
	})

	test('makes progress even when the sizes are unknown', () => {
		expect(snapshotsToDeleteInWave([{size: 0}, {size: 0}, {size: 0}], 1)).toBe(1)
	})

	test('does nothing when nothing is needed or nothing may be removed', () => {
		expect(snapshotsToDeleteInWave(snapshots, 0)).toBe(0)
		expect(snapshotsToDeleteInWave(snapshots, -1)).toBe(0)
	})
})
