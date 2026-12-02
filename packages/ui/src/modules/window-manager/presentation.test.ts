import {describe, expect, it} from 'vitest'

import {sampleSpring, sheetStyle, springAt, springSettleTime} from './presentation'

describe('springAt', () => {
	it('starts where it is asked to, at the speed it is asked to', () => {
		const start = springAt(0.3, 2, 1, 20, 0)
		expect(start.p).toBeCloseTo(0.3, 10)
		expect(start.v).toBeCloseTo(2, 10)
	})

	it('comes to rest at its target without overshooting from rest', () => {
		let previous = 0
		for (let ms = 0; ms <= 600; ms += 5) {
			const {p} = springAt(0, 0, 1, 20, ms / 1000)
			expect(p).toBeGreaterThanOrEqual(previous - 1e-12)
			expect(p).toBeLessThanOrEqual(1)
			previous = p
		}
		expect(springAt(0, 0, 1, 20, 1).p).toBeCloseTo(1, 4)
	})

	it('reports the derivative of its own position', () => {
		const t = 0.08
		const h = 1e-6
		const {v} = springAt(0.2, -3, 1, 20, t)
		const slope = (springAt(0.2, -3, 1, 20, t + h).p - springAt(0.2, -3, 1, 20, t - h).p) / (2 * h)
		expect(v).toBeCloseTo(slope, 4)
	})
})

describe('a retargeted spring', () => {
	it('carries on from the position and velocity it was interrupted at', () => {
		// An open, interrupted 40 ms in by a close
		const interrupted = springAt(0, 0, 1, 22, 0.04)
		expect(interrupted.v).toBeGreaterThan(5)
		const {samples} = sampleSpring(interrupted, 0, 32)
		expect(samples[0]).toBeCloseTo(interrupted.p, 10)
		// The close starts out at the speed the open had
		const h = 1e-6
		expect((springAt(interrupted.p, interrupted.v, 0, 32, h).p - interrupted.p) / h).toBeCloseTo(interrupted.v, 2)
		expect(samples.at(-1)).toBe(0)
	})
})

describe('springSettleTime', () => {
	it('opens in under half a second and closes faster', () => {
		const open = springSettleTime(0, 0, 1, 22)
		const close = springSettleTime(1, 0, 0, 32)
		expect(open).toBeGreaterThan(0.3)
		expect(open).toBeLessThan(0.5)
		expect(close).toBeLessThan(open)
	})

	it('is nothing when already there', () => {
		expect(springSettleTime(1, 0, 1, 20)).toBe(0)
	})
})

describe('sheetStyle', () => {
	it('never leaves both Home and the window faded out', () => {
		for (let i = 0; i <= 100; i++) {
			const p = i / 100
			const total = sheetStyle.surface(p, false).opacity + sheetStyle.home(p, false).opacity
			expect(total).toBeGreaterThanOrEqual(0.999)
			const reduced = sheetStyle.surface(p, true).opacity + sheetStyle.home(p, true).opacity
			expect(reduced).toBeCloseTo(1, 6)
		}
	})

	it('rests with the window fully up and Home gone at p = 1', () => {
		expect(sheetStyle.surface(1, false)).toEqual({transform: 'translateY(0.000px) scale(1.00000)', opacity: 1})
		expect(sheetStyle.home(1, false).opacity).toBe(0)
	})
})
