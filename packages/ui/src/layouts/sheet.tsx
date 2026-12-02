import {useCallback, useRef, useState} from 'react'
import type {Location} from 'react-router-dom'

import {ScrollArea} from '@/components/ui/sheet-scroll-area'
import {useScrollRestoration} from '@/hooks/use-scroll-restoration'
import {cn} from '@/lib/utils'
import {DockSpacer} from '@/modules/desktop/dock'
import {useTuckDockOnScroll} from '@/modules/desktop/dock-tuck'
import {SheetFixedProvider, SheetFixedTarget} from '@/modules/sheet-top-fixed'
import {SheetStickyHeaderProvider, SheetStickyHeaderTarget} from '@/providers/sheet-sticky-header'

import {getSheetScrollRestorationAction} from './sheet-scroll-restoration'

/**
 * One window's content inside the sheet: its own scroller, sticky header and
 * fixed layer. The sheet surface itself, and opening, closing and switching
 * between windows, live in modules/window-manager. Every window keeps its own
 * copy of this while it is kept alive, so scroll positions and headers never
 * leak from one window into the next.
 */
export function SheetWindowContent({
	location,
	active,
	scope,
	onShowStickyHeaderChange,
	children,
}: {
	/** Where this window is: the URL while it is in front, its last place while it is kept alive */
	location: Location
	/** In front and taking input */
	active: boolean
	/** The path prefix this window owns, for its scroll positions */
	scope: string
	onShowStickyHeaderChange?: (show: boolean) => void
	children: React.ReactNode
}) {
	const scrollRef = useRef<HTMLDivElement>(null)
	const [scrollElement, setScrollElement] = useState<HTMLDivElement | null>(null)
	const setScrollViewport = useCallback((element: HTMLDivElement | null) => {
		scrollRef.current = element
		setScrollElement(element)
	}, [])

	useScrollRestoration(scrollRef, getSheetScrollRestorationAction, {location, scope})
	// Only the window in front answers the dock
	useTuckDockOnScroll(active ? scrollElement : null)

	const {pathname} = location
	const isSettingsRoute = /^\/settings(\/|$)/.test(pathname)
	const isAppStoreRoute = /^\/(?:community-)?app-store(\/|$)/.test(pathname)
	// Files fits itself to the sheet at every size: its listing and sidebar scroll
	// inside it, and it handles the dock itself, so the sheet never scrolls
	const isFilesRoute = /^\/files(\/|$)/.test(pathname)
	const isPhotosRoute = /^\/photos(\/|$)/.test(pathname)
	const isFullHeightFeatureRoute = isFilesRoute || isPhotosRoute

	return (
		<SheetStickyHeaderProvider scrollElement={scrollElement} onShowStickyHeaderChange={onShowStickyHeaderChange}>
			<SheetFixedProvider>
				<SheetFixedTarget />
				<SheetStickyHeaderTarget />
				<ScrollArea
					className='umbrel-window-surface-top h-full'
					fade={!isFullHeightFeatureRoute}
					viewportRef={setScrollViewport}
					viewportClassName={cn(
						isSettingsRoute && 'lg:!overflow-hidden lg:[&>div]:!h-full',
						isFilesRoute && '!overflow-hidden [&>div]:!h-full',
						// Search changes the Store header's in-flow height. Let the
						// scroll-linked motion retain its exact depth instead of having
						// browser scroll anchoring silently subtract the rail height.
						isAppStoreRoute && '[overflow-anchor:none]',
					)}
					scrollbarClassName={cn(isSettingsRoute && 'lg:hidden', isFilesRoute && 'hidden')}
				>
					{/* NOTE: Photos listings counter the desktop right padding below to run
					    to the sheet's edge (features/photos/components/listing/surface.tsx):
					    keep those in step */}
					<div
						className={cn(
							'flex flex-col gap-5 px-3 md:px-[40px]',
							isAppStoreRoute || isSettingsRoute || isFilesRoute
								? 'pt-(--page-top)'
								: // Photos' desktop bar is placed against the 48px above it
									isPhotosRoute
									? 'pt-(--page-top) lg:pt-12'
									: 'pt-6 md:pt-12',
							// On a tablet Files and Photos open on a row of controls beside
							// their title, not on a title alone, and a row of controls wants
							// no more above it than a phone gives it. Set as the variable, so
							// everything of theirs that is measured from it follows
							isFullHeightFeatureRoute && 'tablet:[--page-top:clamp(12px,calc(12dvh_-_32px),24px)]',
							isSettingsRoute
								? 'lg:h-full lg:min-h-0 lg:gap-0 lg:pt-0 xl:px-[60px] low:gap-3'
								: isFullHeightFeatureRoute
									? cn('xl:px-[60px]', isFilesRoute && 'h-full')
									: 'xl:px-[70px]',
						)}
					>
						{children}
						{/* Files and Photos keep the dock's clearance inside their own layouts,
						    so a spacer here would only hold them short of the sheet's bottom edge */}
						<DockSpacer className={cn('mt-4', isSettingsRoute && 'lg:hidden', isFullHeightFeatureRoute && 'hidden')} />
					</div>
				</ScrollArea>
			</SheetFixedProvider>
		</SheetStickyHeaderProvider>
	)
}
