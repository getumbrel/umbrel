import {describe, expect, test} from 'vitest'

import {
	avatarCrop,
	avatarRendition,
	renditionSize,
	type AvatarCrop,
} from '@/features/photos/components/people/avatar-crop'

// The square of the picture (in its own pixels) a crop shows
function shown(crop: AvatarCrop, width: number) {
	const side = (width / crop.width) * 100
	return {x: (-crop.left / 100) * side, y: (-crop.top / 100) * side, side}
}

describe('renditionSize', () => {
	test('is the item’s shape with the short edge brought down to the rendition’s', () => {
		expect(renditionSize(4032, 3024, 512)).toEqual({width: (4032 / 3024) * 512, height: 512})
		expect(renditionSize(3024, 4032, 512)).toEqual({width: 512, height: (4032 / 3024) * 512})
	})

	test('a picture smaller than the rendition is never enlarged', () => {
		expect(renditionSize(400, 300, 512)).toEqual({width: 400, height: 300})
	})

	test('frames the same crop the loaded thumbnail would, before it loads', () => {
		const face = {x: 0.49, y: 0.48, width: 0.02, height: 0.04}
		const known = renditionSize(4000, 2000, 512)
		// What the 512 rendition of a 4000×2000 picture measures once loaded
		expect(avatarCrop(face, known.width, known.height, 180)).toEqual(avatarCrop(face, 1024, 512, 180))
	})
})

describe('avatarCrop', () => {
	test('centres the circle on the face, padded', () => {
		// 100px face in the middle of a 1000×500 picture
		const crop = avatarCrop({x: 0.45, y: 0.4, width: 0.1, height: 0.2}, 1000, 500, 96)
		const square = shown(crop, 1000)
		expect(square.side).toBeCloseTo(210)
		expect(square.x + square.side / 2).toBeCloseTo(500)
		expect(square.y + square.side / 2).toBeCloseTo(250)
		// The picture keeps its shape inside the circle
		expect(crop.width / crop.height).toBeCloseTo(2)
	})

	test.each([
		['landscape', 1000, 500],
		['portrait', 500, 1000],
		['square', 512, 512],
		['panorama', 4000, 512],
	])('never shows past the edges of a %s picture', (_name, width, height) => {
		for (const face of [
			{x: 0, y: 0, width: 0.1, height: 0.1},
			{x: 0.9, y: 0.9, width: 0.1, height: 0.1},
			{x: 0.3, y: 0, width: 0.4, height: 1},
			{x: 0, y: 0, width: 1, height: 1},
		]) {
			const square = shown(avatarCrop(face, width, height, 200), width)
			expect(square.x).toBeGreaterThanOrEqual(-1e-9)
			expect(square.y).toBeGreaterThanOrEqual(-1e-9)
			expect(square.x + square.side).toBeLessThanOrEqual(width + 1e-9)
			expect(square.y + square.side).toBeLessThanOrEqual(height + 1e-9)
			expect(square.side).toBeLessThanOrEqual(Math.min(width, height) + 1e-9)
		}
	})

	test('slides back inside when the face is at an edge', () => {
		const square = shown(avatarCrop({x: 0, y: 0.4, width: 0.1, height: 0.2}, 1000, 500, 96), 1000)
		expect(square.x).toBe(0)
		expect(square.y + square.side / 2).toBeCloseTo(250)
	})

	test('a small face is framed close, stretched as far as it stays a face and no further', () => {
		// A 20px face: padded it is 42px. A 96px avatar shows it at that (2.3x)
		const face = {x: 0.49, y: 0.48, width: 0.02, height: 0.04}
		expect(shown(avatarCrop(face, 1000, 500, 96), 1000).side).toBeCloseTo(42)
		// … a 240px one would stretch it past 4x, and shows 60px of picture instead
		expect(shown(avatarCrop(face, 1000, 500, 240), 1000).side).toBeCloseTo(60)
	})

	test('a face bigger than the picture allows gets the whole short edge', () => {
		const square = shown(avatarCrop({x: 0.2, y: 0.1, width: 0.6, height: 0.8}, 400, 600, 96), 400)
		expect(square.side).toBe(400)
		expect(square.x).toBe(0)
	})

	test('a face that was never located gets the centre square', () => {
		const square = shown(avatarCrop({x: 0, y: 0, width: 0, height: 0}, 1000, 500, 96), 1000)
		expect(square).toEqual({x: 250, y: 0, side: 500})
	})
})

describe('avatarRendition', () => {
	const sizes = [192, 512, 1280] as const
	// A 4032×3024 photo
	const pick = (faceShare: number, devicePx: number, allowed: readonly number[] = sizes) =>
		avatarRendition({x: 0.4, y: 0.4, width: faceShare * 0.75, height: faceShare}, 4032, 3024, devicePx, allowed)

	test('a face that fills its photo is drawn from the smallest rendition that keeps it sharp', () => {
		// Half the short edge: 96px of the 192, padded past the whole of it
		expect(pick(0.5, 180)).toBe(192)
		expect(pick(0.5, 360)).toBe(512)
	})

	test('a face in a crowd takes the largest rendition allowed', () => {
		// 4% of the short edge: 20px of the 512, 51px of the 1280
		expect(pick(0.04, 192)).toBe(1280)
		expect(pick(0.04, 192, [192, 512])).toBe(512)
		expect(pick(0.04, 36, [192])).toBe(192)
	})

	test('takes no more than it needs', () => {
		// 20% of the short edge: 102px of the 512, padded 215px, sharp up to 268px
		expect(pick(0.2, 260)).toBe(512)
		expect(pick(0.2, 280)).toBe(1280)
	})

	test('does not ask for a rendition the picture is too small to fill', () => {
		// A 600×400 picture is whole in the 512 (never enlarged): the 1280 holds no more
		expect(avatarRendition({x: 0.4, y: 0.4, width: 0.03, height: 0.04}, 600, 400, 300, sizes)).toBe(512)
	})

	test('a face never located is given enough of the picture to fill the circle', () => {
		const none = {x: 0, y: 0, width: 0, height: 0}
		expect(avatarRendition(none, 4032, 3024, 180, sizes)).toBe(192)
		expect(avatarRendition(none, 4032, 3024, 360, sizes)).toBe(512)
	})
})
