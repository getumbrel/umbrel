import {matchRoutes, type RouteObject} from 'react-router-dom'

import {ErrorBoundaryCardFallback} from '@/components/ui/error-boundary-card-fallback'
import {appStoreRoutes} from '@/features/app-store/routes'
import {filesRoutes} from '@/features/files/routes'
import {photosRoutes} from '@/features/photos/routes'
import {CommunityAppPage, CommunityAppStoreHome} from '@/modules/prefetch/lazy-routes'
import {Settings} from '@/routes/settings'

import {isSheetWindow, sectionForPath, type WindowId} from './sections'

const communityAppStoreRoutes: RouteObject[] = [
	{
		path: 'community-app-store/:appStoreId',
		children: [
			{
				index: true,
				Component: CommunityAppStoreHome,
				ErrorBoundary: ErrorBoundaryCardFallback,
			},
			{
				path: ':appId',
				Component: CommunityAppPage,
				ErrorBoundary: ErrorBoundaryCardFallback,
			},
		],
	},
]

const settingsRoutes: RouteObject[] = [
	{
		path: 'settings/*',
		Component: Settings,
		ErrorBoundary: ErrorBoundaryCardFallback,
		children: [
			{
				path: ':settingsDialog',
				Component: Settings,
			},
		],
	},
]

/**
 * Each sheet window's own routes. A window renders them at its own location
 * (window-slot.tsx), so it can stay on screen at its last place while it leaves
 * and stay alive, hidden, while another is in front. The top-level router only
 * needs to know these paths exist (see the window splats in router.tsx).
 */
export const SECTION_ROUTES: Partial<Record<WindowId, RouteObject[]>> = {
	files: filesRoutes,
	photos: photosRoutes,
	'app-store': appStoreRoutes,
	'community-app-store': communityAppStoreRoutes,
	settings: settingsRoutes,
}

/** The path prefix each window owns */
export const SECTION_PREFIX: Partial<Record<WindowId, string>> = {
	files: '/files',
	photos: '/photos',
	'app-store': '/app-store',
	'community-app-store': '/community-app-store',
	settings: '/settings',
}

/**
 * The window a path opens, if its window has a page there. A path under a
 * window's prefix that none of its routes match (`/photos/foo/bar`) is no
 * window: the router's not-found page answers it, as it always has.
 */
export function windowForPath(pathname: string): WindowId | null {
	const id = sectionForPath(pathname)
	if (!isSheetWindow(id)) return id
	return matchRoutes(SECTION_ROUTES[id] ?? [], pathname) ? id : null
}
