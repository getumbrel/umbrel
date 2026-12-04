// The windows umbrelOS presents over Home. A window is a section of the URL
// space: every path under it belongs to it, and query params (a `?dialog=`
// say) never change which window is up. Folder changes in Files, an app page
// in the App Store or a Settings sub-route are moves inside one window, not
// a new window.
export type WindowId = 'files' | 'photos' | 'app-store' | 'settings' | 'community-app-store' | 'edit-widgets'

// Case-insensitive, as the router's own matching is: `/Settings` is Settings
const SECTION_PATTERNS: [WindowId, RegExp][] = [
	['files', /^\/files(\/|$)/i],
	['photos', /^\/photos(\/|$)/i],
	['app-store', /^\/app-store(\/|$)/i],
	['community-app-store', /^\/community-app-store(\/|$)/i],
	['settings', /^\/settings(\/|$)/i],
	['edit-widgets', /^\/edit-widgets(\/|$)/i],
]

/** The window `pathname` belongs to, or null for Home and everything that isn't a window (Machines, login) */
export function sectionForPath(pathname: string): WindowId | null {
	for (const [id, pattern] of SECTION_PATTERNS) if (pattern.test(pathname)) return id
	return null
}

/**
 * Windows that share the sheet surface. Edit widgets is a window too (it covers
 * Home and leaves the same way) but it is its own tray, not a sheet section.
 */
export const SHEET_WINDOWS: readonly WindowId[] = ['files', 'photos', 'app-store', 'community-app-store', 'settings']

export function isSheetWindow(id: WindowId | null): id is WindowId {
	return id !== null && SHEET_WINDOWS.includes(id)
}
