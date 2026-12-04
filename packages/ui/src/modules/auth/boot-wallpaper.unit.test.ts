import assert from 'node:assert/strict'
import test from 'node:test'

import {
	BOOT_WALLPAPER_STORAGE_KEY,
	clearBootWallpaper,
	readBootWallpaperId,
	writeBootWallpaper,
} from './boot-wallpaper.ts'

function memoryStorage() {
	const values = new Map<string, string>()
	return {
		getItem: (key: string) => values.get(key) ?? null,
		setItem: (key: string, value: string) => void values.set(key, value),
		removeItem: (key: string) => void values.delete(key),
	}
}

const login = {color: '200 50% 12%', image: '/assets/wallpapers/generated-avif/thumbnails/1.avif', id: '1'}
const account = {color: '24 90% 12%', image: '/assets/wallpapers/generated-avif/thumbnails/23.avif', id: '23'}

test('signing out paints the login page wallpaper next, not the account that left', () => {
	const storage = memoryStorage()
	writeBootWallpaper(storage, login, {signedOut: true})
	writeBootWallpaper(storage, account, {signedOut: false})
	assert.deepEqual(JSON.parse(storage.getItem(BOOT_WALLPAPER_STORAGE_KEY)!), account)
	clearBootWallpaper(storage)
	assert.deepEqual(JSON.parse(storage.getItem(BOOT_WALLPAPER_STORAGE_KEY)!), login)
})

test('signing out paints nothing when this browser never showed the login page', () => {
	const storage = memoryStorage()
	writeBootWallpaper(storage, account, {signedOut: false})
	clearBootWallpaper(storage)
	assert.equal(storage.getItem(BOOT_WALLPAPER_STORAGE_KEY), null)
})

test('the stored wallpaper stands in on app pages, never on onboarding', () => {
	const storage = memoryStorage()
	writeBootWallpaper(storage, account, {signedOut: false})
	assert.equal(readBootWallpaperId(storage, '/files/Home'), '23')
	assert.equal(readBootWallpaperId(storage, '/onboarding/create-account'), undefined)
})
