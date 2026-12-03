import {describe, expect, it} from 'vitest'

import {fitColumns, fitPhoneApp, fitPhoneColumns, fitRows, homeFit} from './home-fit'

const phoneGrid = {cell: {min: 66, max: 78}, gap: {min: 10, max: 24}}
const regularGrid = {cell: {min: 110, max: 120}, gap: {min: 16, max: 30}}

describe('homeFit', () => {
	it('leaves a tall window alone', () => {
		expect(homeFit({width: 1920, height: 1080})).toEqual({
			phoneScale: false,
			low: false,
			inlineHeader: false,
			tightWidgets: false,
		})
	})

	it('keeps a phone in portrait on its phone layout', () => {
		const fit = homeFit({width: 393, height: 659})
		expect(fit.phoneScale).toBe(true)
		expect(fit.inlineHeader).toBe(false)
	})

	it('puts the logo beside the greeting on short phones, and keeps their widget names', () => {
		const fit = homeFit({width: 382, height: 580})
		expect(fit.inlineHeader).toBe(true)
		expect(fit.tightWidgets).toBe(false)
	})

	it('uses the phone scale for a phone in landscape', () => {
		const fit = homeFit({width: 750, height: 296})
		expect(fit.phoneScale).toBe(true)
		expect(fit.inlineHeader).toBe(true)
		expect(fit.tightWidgets).toBe(true)
	})

	it('counts sideways phones and outer displays as phones, however wide', () => {
		for (const size of [
			{width: 382, height: 580},
			{width: 594, height: 368},
			{width: 832, height: 420},
		]) {
			expect(homeFit(size).phoneScale).toBe(true)
		}
	})

	it('leaves tablets and inner displays off the phone scale', () => {
		for (const size of [
			{width: 669, height: 867},
			{width: 744, height: 1047},
			{width: 951, height: 585},
		]) {
			expect(homeFit(size).phoneScale).toBe(false)
		}
	})

	it('tightens a tablet in landscape without using the phone scale', () => {
		const fit = homeFit({width: 1133, height: 658, touch: true})
		expect(fit.phoneScale).toBe(false)
		expect(fit.inlineHeader).toBe(true)
		expect(fit.tightWidgets).toBe(true)
	})

	it('keeps the regular Home in a laptop browser as short as a tablet on its side', () => {
		for (const size of [
			{width: 1366, height: 657},
			{width: 1280, height: 632},
			{width: 1133, height: 658},
		]) {
			expect(homeFit(size)).toEqual({phoneScale: false, low: false, inlineHeader: false, tightWidgets: false})
		}
	})

	it('tightens a short window below desktop widths, touchscreen or not', () => {
		expect(homeFit({width: 951, height: 650}).tightWidgets).toBe(true)
		expect(homeFit({width: 951, height: 650, touch: true}).tightWidgets).toBe(true)
	})
})

describe('fitColumns', () => {
	it('keeps four columns on a narrow outer display', () => {
		const {columns, cellW, gapX} = fitColumns({width: 324, maxColumns: 4, ...phoneGrid})
		expect(columns).toBe(4)
		expect(cellW).toBe(73)
		expect(gapX).toBeCloseTo(10.67, 1)
	})

	it('and on a 320px phone', () => {
		const {columns, cellW, gapX} = fitColumns({width: 300, maxColumns: 4, ...phoneGrid})
		expect(columns).toBe(4)
		expect(cellW).toBe(67)
		expect(gapX).toBeCloseTo(10.67, 1)
	})

	it("spreads a phone's four columns over its width", () => {
		const {columns, cellW, gapX} = fitColumns({width: 355, maxColumns: 4, ...phoneGrid})
		expect(columns).toBe(4)
		expect(cellW).toBe(78)
		expect(gapX).toBeCloseTo(14.33, 1)
	})

	it('narrows cells before losing a column on an inner display', () => {
		const {columns, cellW, gapX} = fitColumns({width: 637, maxColumns: 6, ...regularGrid})
		expect(columns).toBe(5)
		expect(cellW).toBe(114)
		expect(gapX).toBeGreaterThanOrEqual(16)
	})

	it('keeps the full grid on a large screen', () => {
		expect(fitColumns({width: 870, maxColumns: 6, ...regularGrid})).toEqual({columns: 6, cellW: 120, gapX: 30})
	})

	it('never overflows the width', () => {
		for (let width = 300; width <= 1000; width += 7) {
			const {columns, cellW, gapX} = fitColumns({width, maxColumns: 6, ...regularGrid})
			expect(columns * cellW + (columns - 1) * gapX).toBeLessThanOrEqual(width + 0.001)
		}
	})

	it('survives the width being unmeasured', () => {
		expect(fitColumns({width: 0, maxColumns: 6, ...regularGrid}).columns).toBe(0)
	})
})

describe('fitRows', () => {
	const gap = {min: 12, max: 32}

	it('fits a second row a 1440×800 laptop used to miss', () => {
		expect(fitRows({height: 257, rowH: 110, gap, gapAbove: true}).rows).toBe(2)
	})

	it('spreads rows over a tall screen, up to the most gap allowed', () => {
		const {rows, gapY} = fitRows({height: 717, rowH: 110, gap, gapAbove: true})
		expect(rows).toBe(5)
		expect(gapY).toBe(32)
	})

	it('keeps the smallest gap when rows only just fit', () => {
		expect(fitRows({height: 110 * 2 + 12, rowH: 110, gap}).gapY).toBe(12)
	})

	it('never overflows the height', () => {
		for (let height = 100; height <= 1200; height += 13) {
			for (const gapAbove of [true, false]) {
				const {rows, gapY} = fitRows({height, rowH: 110, gap, gapAbove})
				const gaps = gapAbove ? rows : Math.max(0, rows - 1)
				expect(rows * 110 + gaps * gapY).toBeLessThanOrEqual(height + 0.001)
			}
		}
	})
})

describe('fitPhoneColumns', () => {
	// Where the first icon starts, and how far apart two icons are
	const spacing = (width: number) => {
		const {columns, cellW, gapX} = fitPhoneColumns({width, gap: 10})!
		const pitch = cellW + gapX
		const icon = Math.max(52, Math.min(56, Math.round(pitch - 20)))
		const gridW = columns * cellW + (columns - 1) * gapX
		return {icon, margin: (width - gridW) / 2 + (cellW - icon) / 2, between: pitch - icon}
	}

	it('spaces a phone as its own home screen does, with a little more air: 32px all round 56px icons', () => {
		const {icon, margin, between} = spacing(382)
		expect(icon).toBe(56)
		expect(margin).toBeCloseTo(31.6, 1)
		expect(between).toBeCloseTo(31.6, 1)
	})

	it('keeps the edges as far from the icons as the icons are from each other', () => {
		for (const width of [320, 344, 375, 390, 402]) {
			const {margin, between} = spacing(width)
			expect(margin).toBeCloseTo(between, 5)
			expect(between).toBeGreaterThanOrEqual(20)
		}
	})

	it('stops spreading on a window wider than a phone', () => {
		const {margin, between} = spacing(600)
		expect(between).toBe(36)
		expect(margin).toBeGreaterThan(between)
	})

	it('leaves a screen too narrow for four to the general fit', () => {
		expect(fitPhoneColumns({width: 240, gap: 10})).toBeUndefined()
	})
})

describe('fitPhoneApp', () => {
	const gap = {min: 0, max: 20}
	// Two rows with room to spare, whatever the icon
	const roomy = {height: 190}
	// What a cell adds to its icon under a 12px name: 8px above, 5px between, a 15px line, 4px below
	const CHROME = 32

	it('sizes the icon to the columns, 20px from the next, up to its biggest', () => {
		// A 393px phone
		expect(fitPhoneApp({pitch: 89.8, scarce: false, gap, rowsIn: roomy})).toMatchObject({icon: 56, label: 12})
		// A 320px phone
		expect(fitPhoneApp({pitch: 75, scarce: false, gap, rowsIn: roomy})).toMatchObject({icon: 55, label: 12})
	})

	it('stays between its smallest and its biggest', () => {
		expect(fitPhoneApp({pitch: 60, scarce: false, gap, rowsIn: roomy}).icon).toBe(52)
		expect(fitPhoneApp({pitch: 140, scarce: false, gap, rowsIn: roomy}).icon).toBe(56)
	})

	it('makes the cell as tall as the icon, its name and the space around them', () => {
		expect(fitPhoneApp({pitch: 101, scarce: false, gap, rowsIn: roomy})).toEqual({
			icon: 56,
			label: 12,
			pad: 8,
			gap: 5,
			cellH: 56 + CHROME,
		})
	})

	it('keeps the three rows a 390×664 phone had with 48px icons', () => {
		// Under its widgets: 289px
		const app = fitPhoneApp({pitch: 97, scarce: false, gap, rowsIn: {height: 289, gapAbove: true}})
		expect(app.icon).toBe(56)
		expect(fitRows({height: 289, rowH: app.cellH, gap, gapAbove: true}).rows).toBe(3)
	})

	it('gives way a little to keep a row', () => {
		const app = fitPhoneApp({pitch: 97, scarce: false, gap, rowsIn: {height: 259, gapAbove: true}})
		expect(app).toMatchObject({icon: 54, label: 12})
		expect(fitRows({height: 259, rowH: app.cellH, gap, gapAbove: true}).rows).toBe(3)
	})

	it('but only a little: then a phone keeps its size and lets the row go', () => {
		expect(fitPhoneApp({pitch: 97, scarce: false, gap, rowsIn: {height: 250, gapAbove: true}}).icon).toBe(56)
	})

	it('gives way all the way where rows are scarce', () => {
		// A phone on its side: two rows only fit near the smallest size
		const app = fitPhoneApp({pitch: 88, scarce: true, gap, rowsIn: {height: 164}})
		expect(app.icon).toBe(50)
		expect(fitRows({height: 164, rowH: app.cellH, gap}).rows).toBe(2)
	})

	it('never costs a row its smallest size would have kept', () => {
		for (let height = 60; height <= 700; height += 7) {
			for (const scarce of [true, false]) {
				for (const gapAbove of [true, false]) {
					const smallest = scarce ? 48 : 52
					const {icon} = fitPhoneApp({pitch: 101, scarce, gap, rowsIn: {height, gapAbove}})
					const rows = (iconSize: number) => fitRows({height, rowH: iconSize + CHROME, gap, gapAbove}).rows
					expect(icon).toBeGreaterThanOrEqual(smallest)
					expect(rows(icon)).toBe(rows(smallest))
				}
			}
		}
	})
})
