import {useEffect, useState} from 'react'

import {isOwner, prefetchHome, prefetchSection, warmUser, whenAppSettled, type TrpcUtils} from '@/modules/prefetch'
import {preloadSettingsDialogs} from '@/routes/settings'
import {trpcReact} from '@/trpc/trpc'
import {MS_PER_MINUTE} from '@/utils/date-time'

import {getWallpaperAvifUrl, wallpapers} from './wallpaper'

/**
 * Warms what the windows show first, once per session after login, so that
 * opening one for the first time doesn't show placeholders or switches flipping
 * from their default. The windows' own lists are in `modules/prefetch`; this
 * only decides when, and adds a few one-offs that belong to no window.
 */
export function Prefetcher() {
	const utils = trpcReact.useUtils()
	const isLoggedInQ = trpcReact.user.isLoggedIn.useQuery()
	const [triggered, setTriggered] = useState(false)
	const isLoggedIn = Boolean(isLoggedInQ.data)

	// Home's queries go out together the moment the session is known, rather
	// than each waiting for the gate above it (the login check, the RAID check,
	// the app list, then the widgets) to render first
	useEffect(() => {
		if (isLoggedIn) void prefetchHome(utils)
	}, [isLoggedIn])

	// Once, when the page has settled (see whenAppSettled). Not when the
	// network first goes quiet: on a load straight into a window, that is still
	// that window's first load
	useEffect(() => {
		if (!isLoggedIn || triggered) return
		let cancelled = false
		void whenAppSettled().then(() => {
			if (cancelled) return
			setTriggered(true)
			performPrefetch(utils)
		})
		return () => {
			cancelled = true
		}
	}, [isLoggedIn, triggered])

	return null
}

function performPrefetch(utils: TrpcUtils) {
	// One window at a time, in the order people tend to open them, so the warm-up
	// never floods the socket ahead of something the person actually asked for
	const order = ['settings', 'files', 'app-store', 'photos'] as const
	void order
		.reduce<Promise<unknown>>((previous, id) => previous.then(() => prefetchSection(id, utils)), Promise.resolve())
		// Settings' dialogs last, and only here, on idle: two dozen small chunks,
		// none of which a press on the dock should wait behind
		.then(() => preloadSettingsDialogs())
		.catch(() => {})

	const warm = {gcTime: 60 * MS_PER_MINUTE}
	// Cmd+K frequent apps, and the Machines OS catalog metadata (Machines are the owner's)
	void utils.apps.recentlyOpened.prefetch(undefined, warm)
	void warmUser(utils).then((user) => (isOwner(user) ? utils.machines.osImages.prefetch(undefined, warm) : undefined))

	for (const wallpaper of wallpapers) {
		const link = document.createElement('link')
		link.rel = 'prefetch'
		link.type = 'image/avif'
		link.href = getWallpaperAvifUrl(wallpaper, 'thumbnails')
		document.head.appendChild(link)
	}
}
