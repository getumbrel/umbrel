// Paints the last wallpaper this browser showed, blurred as the app first
// shows it, before the app's code has loaded. Without it a load (a refresh, a
// deep link, signing in on an older build) painted black, then a solid colour,
// then the wallpaper. A plain same-origin script, not inline, for the CSP.
// The app writes the record (modules/auth/boot-wallpaper.ts, same key) and
// removes the layer once its own page is on screen (the login page and Home
// once their wallpaper has painted, every other page as it renders).
// It blocks first paint, so it stays tiny, and index.html asks for it with a
// version (?v=) under /assets/, which umbreld serves as immutable: no
// revalidation round trip on each load. Bump the version when changing this.
// Only a same-origin path is taken from storage (not //host).
// Not on pages that never show the account's wallpaper (onboarding, which can
// follow a factory reset; the RAID error; the static IP check; factory reset):
// what is stored may be the previous account's.
try {
	var boot = /^\/(onboarding|raid-error|confirm-static-ip|factory-reset)(\/|$)/.test(location.pathname)
		? null
		: JSON.parse(localStorage.getItem('umbrel-boot-wallpaper') || 'null')
	if (boot && typeof boot.color === 'string' && typeof boot.image === 'string' && /^\/(?![/\\])/.test(boot.image)) {
		var root = document.documentElement.style
		root.setProperty('--wallpaper-theme-color', boot.color)
		root.setProperty('--boot-wallpaper', 'url("' + boot.image.replace(/["\\]/g, '') + '")')
	}
} catch {
	// Storage can be unavailable (private modes); the page just starts plain
}
