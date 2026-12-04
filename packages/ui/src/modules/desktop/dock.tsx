import {motion, useMotionValue, useReducedMotion} from 'motion/react'
import React, {useSyncExternalStore} from 'react'
import {useTranslation} from 'react-i18next'
import {useLocation, useNavigate} from 'react-router-dom'
import {useWindowSize} from 'react-use'

import {Glass} from '@/components/ui/glass'
import {getFilesEntryPath} from '@/features/files/utils/last-files-path'
import {useAppsWithUpdates} from '@/hooks/use-apps-with-updates'
import {useIsMobile} from '@/hooks/use-is-mobile'
import {useSettingsNotificationCount} from '@/hooks/use-settings-notification-count'
import {cn} from '@/lib/utils'
import {prefetchSection} from '@/modules/prefetch'
import type {WindowId} from '@/modules/window-manager/store'
import {systemAppsKeyed} from '@/providers/apps'
import {useWallpaper} from '@/providers/wallpaper'
import {trpcReact} from '@/trpc/trpc'
import {useLinkToDialog} from '@/utils/dialog'
import {IS_IPHONE_BROWSER} from '@/utils/misc'
import {tw} from '@/utils/tw'

import {DockItem} from './dock-item'
import {useDockTuck} from './dock-tuck'
import {homeFit} from './home-fit'
import {prefetchRouteChunks} from './prefetch-route-chunks'

// Safari's bar floats just below the window on an iPhone, so the dock can sit lower
// there. No lower than this, though: Safari reads the band's colour 4px up from the edge
const DOCK_BOTTOM_PADDING_PX = IS_IPHONE_BROWSER ? 4 : 10
const DOCK_SIDE_PADDING_PX = 12
// The most items it holds, and the least space it leaves either side of the window
const DOCK_MAX_ITEMS = 6
const DOCK_MIN_WINDOW_MARGIN_PX = 8

const DOCK_DIMENSIONS_PX = {
	preview: {
		iconSize: 50,
		iconSizeZoomed: 80,
		padding: 12,
	},
	desktop: {
		iconSize: 50,
		iconSizeZoomed: 80,
		padding: 12,
	},
	mobile: {
		iconSize: 48,
		iconSizeZoomed: 60,
		padding: 8,
	},
} as const

type DockDimensionsPx = {
	iconSize: number
	iconSizeZoomed: number
	padding: number
	dockHeight: number
	gap: number
	/** Space under the dock */
	bottom: number
}

// The window's bottom safe area: on an iPhone on its side, what Safari keeps
// clear for the home indicator. Only CSS can read it, so a hidden element that tracks
// it is measured, once for every dock, spacer and positioner. It's kept current: the
// safe area can change without the window resizing, as when an app showing umbrelOS
// changes what its own bars cover, and a stale value puts the dock and its spacer out
// of step.
let safeAreaBottom = 0
const safeAreaListeners = new Set<() => void>()
let safeAreaProbe: HTMLDivElement | undefined

function subscribeToSafeAreaBottom(listener: () => void) {
	safeAreaListeners.add(listener)
	if (!safeAreaProbe) {
		const probe = document.createElement('div')
		probe.style.cssText =
			'position:fixed;left:0;bottom:0;width:0;height:env(safe-area-inset-bottom);visibility:hidden;pointer-events:none'
		document.body.append(probe)
		new ResizeObserver(() => {
			const height = probe.getBoundingClientRect().height
			if (height === safeAreaBottom) return
			safeAreaBottom = height
			safeAreaListeners.forEach((notify) => notify())
		}).observe(probe)
		safeAreaBottom = probe.getBoundingClientRect().height
		safeAreaProbe = probe
	}
	return () => safeAreaListeners.delete(listener)
}

function useSafeAreaBottom() {
	return useSyncExternalStore(subscribeToSafeAreaBottom, () => safeAreaBottom)
}

function useDockDimensions(options?: {isPreview?: boolean}): DockDimensionsPx {
	const isMobile = useIsMobile()
	const windowSize = useWindowSize()
	const bottom = Math.max(DOCK_BOTTOM_PADDING_PX, useSafeAreaBottom())

	if (options?.isPreview) {
		const {iconSize, iconSizeZoomed, padding} = DOCK_DIMENSIONS_PX.preview
		return {iconSize, iconSizeZoomed, padding, dockHeight: iconSize + padding * 2, gap: 10, bottom}
	}

	// A phone on its side is wider than the mobile breakpoint, but it's still a phone
	const compact = isMobile || homeFit(windowSize).phoneScale
	const dimensions = compact ? DOCK_DIMENSIONS_PX.mobile : DOCK_DIMENSIONS_PX.desktop
	const {iconSizeZoomed, padding} = dimensions
	const gap = compact ? 8 : 10
	// Icons give way on the narrowest outer displays so the dock stays on screen
	const roomForIcons =
		windowSize.width - (DOCK_MIN_WINDOW_MARGIN_PX + DOCK_SIDE_PADDING_PX) * 2 - gap * (DOCK_MAX_ITEMS - 1)
	const iconSize = Math.min(dimensions.iconSize, Math.floor(roomForIcons / DOCK_MAX_ITEMS))
	return {iconSize, iconSizeZoomed, padding, dockHeight: iconSize + padding * 2, gap, bottom}
}

export function Dock() {
	const {t} = useTranslation()
	const {pathname} = useLocation()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	const mouseX = useMotionValue(Infinity)
	const settingsNotificationCount = useSettingsNotificationCount()
	const {appsWithUpdates} = useAppsWithUpdates()
	const {iconSize, iconSizeZoomed, padding, dockHeight, gap, bottom} = useDockDimensions()
	const {wallpaperImgRef} = useWallpaper()
	const tucked = useDockTuck((state) => state.tucked)
	const reduceMotion = useReducedMotion()
	// Pressing an icon warms its window's code and first screen of data, so
	// what's there when it opens is already loaded
	const utils = trpcReact.useUtils()

	// Members browse the app store read-only, updates are owner-only
	const {data: user} = trpcReact.user.get.useQuery()
	const isMember = user?.role === 'member'
	const isOwner = user?.role === 'owner'

	const appUpdateCount = appsWithUpdates.length

	// Read sessionStorage at click time, not render time, because React Compiler
	// may cache the render-time read and return a stale value.
	const navigateToLastFilesPath = (e: React.MouseEvent) => {
		e.preventDefault()
		navigate(getFilesEntryPath(user))
	}

	return (
		<div
			// The pointer reaching the dock precedes a click by a few hundred ms —
			// enough to finish warming a route chunk the idle prefetch didn't get to
			onPointerEnter={prefetchRouteChunks}
			onPointerMove={(e) => e.pointerType === 'mouse' && mouseX.set(e.pageX)}
			onPointerLeave={() => mouseX.set(Infinity)}
			// Rises with Home, on the compositor (see index.css)
			className='umbrel-dock-enter shrink-0 transform-gpu will-change-transform'
		>
			<motion.div
				animate={{y: tucked ? dockHeight + bottom : 0}}
				initial={false}
				transition={reduceMotion ? {duration: 0} : dockTuckSpring}
			>
				<Glass
					{...dockGlassProps}
					// Only on the bare desktop: the WebGL fallback lens sees just the
					// wallpaper, and on other routes page content scrolls under the dock
					refractionTarget={pathname === '/' ? wallpaperImgRef : undefined}
					className={dockClass}
					style={{
						height: dockHeight,
						paddingBottom: padding,
						gap,
					}}
				>
					<DockItem
						iconSize={iconSize}
						iconSizeZoomed={iconSizeZoomed}
						to={systemAppsKeyed['UMBREL_files'].systemAppTo}
						onClick={navigateToLastFilesPath}
						windows={FILES_WINDOWS}
						onPress={() => void prefetchSection('files', utils, {pathname: getFilesEntryPath(user)})}
						bg={systemAppsKeyed['UMBREL_files'].icon}
						label={t('files')}
						mouseX={mouseX}
					/>
					<DockItem
						iconSize={iconSize}
						iconSizeZoomed={iconSizeZoomed}
						to={systemAppsKeyed['UMBREL_photos'].systemAppTo}
						windows={PHOTOS_WINDOWS}
						onPress={() => void prefetchSection('photos', utils)}
						bg={systemAppsKeyed['UMBREL_photos'].icon}
						label={t('photos')}
						mouseX={mouseX}
					/>
					<DockItem
						iconSize={iconSize}
						iconSizeZoomed={iconSizeZoomed}
						to={systemAppsKeyed['UMBREL_app-store'].systemAppTo}
						windows={APP_STORE_WINDOWS}
						onPress={() => void prefetchSection('app-store', utils)}
						bg={systemAppsKeyed['UMBREL_app-store'].icon}
						label={t('app-store.title')}
						notificationCount={isMember ? undefined : appUpdateCount}
						mouseX={mouseX}
					/>
					{isOwner && (
						<DockItem
							iconSize={iconSize}
							iconSizeZoomed={iconSizeZoomed}
							to={systemAppsKeyed['UMBREL_machines'].systemAppTo}
							open={pathname.startsWith(systemAppsKeyed['UMBREL_machines'].systemAppTo)}
							bg={systemAppsKeyed['UMBREL_machines'].icon}
							label={t('machines')}
							mouseX={mouseX}
						/>
					)}
					<DockItem
						iconSize={iconSize}
						iconSizeZoomed={iconSizeZoomed}
						to={systemAppsKeyed['UMBREL_settings'].systemAppTo}
						windows={SETTINGS_WINDOWS}
						onPress={() => void prefetchSection('settings', utils)}
						bg={systemAppsKeyed['UMBREL_settings'].icon}
						label={t('settings')}
						notificationCount={settingsNotificationCount}
						mouseX={mouseX}
					/>
					<DockItem
						iconSize={iconSize}
						iconSizeZoomed={iconSizeZoomed}
						to={linkToDialog('live-usage')}
						open={pathname.startsWith(systemAppsKeyed['UMBREL_live-usage'].systemAppTo)}
						bg={systemAppsKeyed['UMBREL_live-usage'].icon}
						label={t('live-usage')}
						mouseX={mouseX}
					/>
				</Glass>
			</motion.div>
		</div>
	)
}

export function DockPreview() {
	const mouseX = useMotionValue(Infinity)
	const {iconSize, iconSizeZoomed, padding, dockHeight} = useDockDimensions({isPreview: true})

	return (
		<Glass
			{...dockGlassProps}
			className={dockPreviewClass}
			style={{
				height: dockHeight,
				paddingBottom: padding,
			}}
		>
			<DockItem
				bg={systemAppsKeyed['UMBREL_files'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
			<DockItem
				bg={systemAppsKeyed['UMBREL_photos'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
			<DockItem
				bg={systemAppsKeyed['UMBREL_app-store'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
			<DockItem
				bg={systemAppsKeyed['UMBREL_machines'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
			<DockItem
				bg={systemAppsKeyed['UMBREL_settings'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
			<DockItem
				bg={systemAppsKeyed['UMBREL_live-usage'].icon}
				mouseX={mouseX}
				iconSize={iconSize}
				iconSizeZoomed={iconSizeZoomed}
			/>
		</Glass>
	)
}

// How much of the bottom of the screen the dock takes, in px: what content
// that runs beneath it must leave clear to scroll fully into view
export function useDockClearance() {
	const {dockHeight, bottom} = useDockDimensions()
	return dockHeight + bottom
}

export function DockSpacer({className}: {className?: string}) {
	const height = useDockClearance()
	return <div className={cn('w-full shrink-0', className)} style={{height}} />
}

export function DockBottomPositioner({children}: {children: React.ReactNode}) {
	const {bottom} = useDockDimensions()
	return (
		// Held off the edge rather than padded down to it: Safari on an iPhone reads the
		// colour for the band under its bar from the layer it finds in that gap, and a
		// sheet has one there for it (see SheetContent)
		<div className='fixed left-[calc(50%+var(--safe-center-shift))] z-50 -translate-x-1/2' style={{bottom}}>
			{children}
		</div>
	)
}

// The windows each dock item opens: the item shows as open the moment one of
// them is asked for. Community stores live outside /app-store but are still the App Store
const FILES_WINDOWS: readonly WindowId[] = ['files']
const PHOTOS_WINDOWS: readonly WindowId[] = ['photos']
const APP_STORE_WINDOWS: readonly WindowId[] = ['app-store', 'community-app-store']
const SETTINGS_WINDOWS: readonly WindowId[] = ['settings']

// Critically damped: the dock leaves and returns without bouncing
const dockTuckSpring = {type: 'spring' as const, stiffness: 400, damping: 40}

// Clearer glass than the widget defaults: barely any blur or tint, hard refraction
const dockGlassProps = {blur: 1.5, saturate: 1.4, brightness: 0.9, scale: 70, chroma: 0.24, bevel: 1.0} as const

const dockClass = tw`mx-auto flex items-end rounded-2xl contrast-more:bg-neutral-900 px-3 shadow-dock-drop shrink-0`
const dockPreviewClass = tw`mx-auto flex items-end gap-4 rounded-2xl px-3 shadow-dock-drop shrink-0`
