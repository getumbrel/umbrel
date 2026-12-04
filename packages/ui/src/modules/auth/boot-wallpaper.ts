// The record public/boot-wallpaper.js reads on the next load, to paint a
// wallpaper before any of the app's code has run. Plain TypeScript with no
// imports, so the logout path (unit-tested under node) can clear it.

export const BOOT_WALLPAPER_STORAGE_KEY = 'umbrel-boot-wallpaper'
// The login page's own wallpaper, kept apart so signing out can go back to it
const LOGIN_WALLPAPER_STORAGE_KEY = 'umbrel-boot-wallpaper-login'

type BootStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>

/**
 * Records the wallpaper on screen. Shown while signed out it is the login
 * page's, which every visitor to the device sees anyway, and is kept as that
 * too; an account's own is only ever the current record.
 */
export function writeBootWallpaper(
	storage: BootStorage,
	record: {color: string; image: string; id: string},
	{signedOut}: {signedOut: boolean},
) {
	try {
		const value = JSON.stringify(record)
		storage.setItem(BOOT_WALLPAPER_STORAGE_KEY, value)
		if (signedOut) storage.setItem(LOGIN_WALLPAPER_STORAGE_KEY, value)
	} catch {
		// Storage can be unavailable; the next load just starts plain
	}
}

// Pages that never show the account's wallpaper; the same list as in
// public/assets/boot-wallpaper.js
const PLAIN_PAGE = /^\/(onboarding|raid-error|confirm-static-ip|factory-reset)(\/|$)/

/**
 * The wallpaper the last load ended on, to stand in until the server says
 * which it is. The same one public/assets/boot-wallpaper.js has painted, so
 * the app draws on from it rather than from black.
 */
export function readBootWallpaperId(storage: Pick<Storage, 'getItem'>, pathname: string): string | undefined {
	if (PLAIN_PAGE.test(pathname)) return undefined
	try {
		const record = JSON.parse(storage.getItem(BOOT_WALLPAPER_STORAGE_KEY) ?? 'null') as {id?: unknown} | null
		return typeof record?.id === 'string' ? record.id : undefined
	} catch {
		return undefined
	}
}

/**
 * On sign-out the next load is the login page, and it mustn't paint the
 * account that just left: it paints the login page's own wallpaper, or
 * nothing if this browser hasn't seen the login page yet.
 */
export function clearBootWallpaper(storage: BootStorage) {
	try {
		const login = storage.getItem(LOGIN_WALLPAPER_STORAGE_KEY)
		if (login) storage.setItem(BOOT_WALLPAPER_STORAGE_KEY, login)
		else storage.removeItem(BOOT_WALLPAPER_STORAGE_KEY)
	} catch {
		// Nothing to clear
	}
}

/** Takes the boot layer away once the app's own wallpaper is on screen over it */
export function removeBootWallpaperLayer() {
	if (typeof document === 'undefined') return
	document.getElementById('boot-wallpaper')?.remove()
}
