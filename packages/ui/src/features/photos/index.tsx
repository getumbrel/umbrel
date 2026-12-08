import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {Suspense, useEffect, useLayoutEffect, useRef, useState} from 'react'
import {ErrorBoundary} from 'react-error-boundary'
import {useTranslation} from 'react-i18next'
import {HiMenuAlt2} from 'react-icons/hi'
import {Outlet, useLocation, useParams} from 'react-router-dom'

import {ErrorBoundaryCardFallback} from '@/components/ui/error-boundary-card-fallback'
import {SheetHeader, SheetTitle} from '@/components/ui/sheet'
import {MobileSidebarWrapper} from '@/features/files/components/sidebar/mobile-sidebar-wrapper'
import {ActionsBar} from '@/features/photos/components/actions-bar'
import {MobileActions} from '@/features/photos/components/actions-bar/mobile-actions'
import {PhotosHiddenProvider, usePhotosHidden} from '@/features/photos/components/hidden-context'
import {useBarDrop} from '@/features/photos/components/listing/surface'
import {MobileSearch, useSearchEngaged} from '@/features/photos/components/search'
import {PhotosSelectionProvider} from '@/features/photos/components/selection-context'
import {Sidebar} from '@/features/photos/components/sidebar'
import {UploadDropZone} from '@/features/photos/components/upload-drop-zone'
import {PhotosViewProvider} from '@/features/photos/components/view-context'
import {usePhotosEvents} from '@/features/photos/hooks/use-photos-events'
import {useIsMobile, useIsPhone} from '@/hooks/use-is-mobile'
import {cn} from '@/lib/utils'
import {HttpUrlAuthorizerProvider} from '@/modules/auth/http-url-authorizer'
import {DockSpacer} from '@/modules/desktop/dock'
import {trpcReact} from '@/trpc/trpc'
import {lazyWithPreload} from '@/utils/lazy-with-preload'

// The sheet's title row. On phones it is also the search's stage: while a
// search is on, the field and its Cancel take the row (the way the desktop
// field takes the actions bar), and the title returns when it ends. Kept
// never shorter than the pills that share it, so their coming and going
// can't move what's below. A phone on its side gives the row to the grid
// (the actions bar takes its controls) until a search needs it. On a tablet,
// as on a desktop, the bar comes up into this row beside the title, and
// keeps its own controls and its own search.
function TitleRow({isMobile, openSidebar}: {isMobile: boolean; openSidebar: () => void}) {
	const {t} = useTranslation()
	const isPhone = useIsPhone()
	const searching = useSearchEngaged() && isPhone
	const reduceMotion = useReducedMotion() ?? false
	const swap = (direction: 1 | -1) =>
		reduceMotion
			? {}
			: {
					initial: {opacity: 0, y: 6 * direction},
					animate: {opacity: 1, y: 0},
					exit: {opacity: 0, y: 6 * direction},
					transition: {duration: 0.2, ease: [0.215, 0.61, 0.355, 1] as const},
				}
	return (
		<SheetHeader
			className={cn('flex flex-col gap-4 md:flex-row md:items-center md:gap-0', !searching && 'phone-side:absolute')}
		>
			{/* Above the listing: the map runs up beneath it on phones */}
			<div className='relative z-10 flex min-h-11 w-full items-center'>
				<AnimatePresence initial={false} mode='popLayout'>
					{searching ? (
						// (Clear of the sheet's close button: see the note on the title's controls below)
						<motion.div key='search' className='mr-9 flex min-w-0 flex-1' {...swap(1)}>
							<MobileSearch />
						</motion.div>
					) : (
						<motion.div key='title' className='flex min-w-0 flex-1 items-center gap-4' {...swap(-1)}>
							{isMobile ? (
								<button
									type='button'
									onClick={openSidebar}
									aria-label={t('photos-sidebar.navigation')}
									className='shrink-0 phone-side:hidden'
								>
									<HiMenuAlt2 className='h-5 w-5 text-white/90' />
								</button>
							) : null}
							<Title />
							{/* Phones: the page's controls, clear of the sheet's close button. Not
							    of its glyph alone: under a finger the button answers across the
							    whole 44px of the sheet's corner, and anything of this row in that
							    square would close the window when tapped. The sheet's own 12px
							    of padding and these 36px keep the last control out of it */}
							<MobileActions className='mr-9 ml-auto lg:hidden phone-side:hidden tablet:hidden' />
						</motion.div>
					)}
				</AnimatePresence>
			</div>
		</SheetHeader>
	)
}

// The sheet's title, at its own size where it fits and as much smaller as it
// takes where it doesn't: of everything in its row, it is what gives. The
// word for Photos is twice as long in some languages as in English. Greek's
// ran past the sidebar's column into the bar's title on desktop, and on a
// phone it squeezed the menu button out of the row. On desktop its box is the
// sidebar's column, less a gap before the bar's own title, which stands right
// after it; on a tablet, a box the bar starts after (see ActionsBar). Fitted when it mounts (it comes and goes with a phone's search)
// and again whenever its row changes size.
function Title() {
	const {t} = useTranslation()
	const title = t('photos')
	const ref = useRef<HTMLHeadingElement>(null)
	useLayoutEffect(() => {
		const element = ref.current
		if (!element?.parentElement) return
		const fit = () => {
			element.style.fontSize = ''
			const [room, needed] = [element.clientWidth, element.scrollWidth]
			// (Next to no room is the title read out but not shown: a phone on its side)
			if (room < 16 || needed <= room) return
			element.style.fontSize = `${(parseFloat(getComputedStyle(element).fontSize) * room) / needed}px`
		}
		fit()
		const observer = new ResizeObserver(fit)
		observer.observe(element.parentElement)
		return () => observer.disconnect()
	}, [title])
	return (
		<SheetTitle
			ref={ref}
			className='mr-2 min-w-0 leading-none whitespace-nowrap lg:mr-3 lg:w-[212px] lg:text-36 panes:text-36 phone-side:sr-only tablet:w-[124px]'
		>
			{title}
		</SheetTitle>
	)
}

const SourceDetailsDialog = lazyWithPreload(() =>
	import('@/features/photos/components/sources/source-details-dialog').then((m) => ({default: m.SourceDetailsDialog})),
)
const ItemViewer = lazyWithPreload(() =>
	import('@/features/photos/components/viewer/item-viewer').then((m) => ({default: m.ItemViewer})),
)
const AddSourceDialog = lazyWithPreload(() =>
	import('@/features/photos/components/sources/add-source-dialog').then((m) => ({default: m.AddSourceDialog})),
)
const CreateAlbumDialog = lazyWithPreload(() =>
	import('@/features/photos/components/albums/create-album-dialog').then((m) => ({default: m.CreateAlbumDialog})),
)
const HidePhotosDialog = lazyWithPreload(() =>
	import('@/features/photos/components/people/hide-photos-dialog').then((m) => ({default: m.HidePhotosDialog})),
)
const MergeDialog = lazyWithPreload(() =>
	import('@/features/photos/components/people/merge-dialog').then((m) => ({default: m.MergeDialog})),
)
const RenameAlbumDialog = lazyWithPreload(() =>
	import('@/features/photos/components/albums/rename-album-dialog').then((m) => ({default: m.RenameAlbumDialog})),
)
const UnmergeDialog = lazyWithPreload(() =>
	import('@/features/photos/components/people/unmerge-dialog').then((m) => ({default: m.UnmergeDialog})),
)
const ShareAlbumDialog = lazyWithPreload(() =>
	import('@/features/photos/components/sharing/share-dialog').then((m) => ({default: m.ShareAlbumDialog})),
)
const ShareLibraryDialog = lazyWithPreload(() =>
	import('@/features/photos/components/sharing/share-dialog').then((m) => ({default: m.ShareLibraryDialog})),
)

// Photos, and Hidden's lock around it: open from the password until Photos
// is closed, which is this unmounting
export default function Photos() {
	return (
		<PhotosHiddenProvider>
			<PhotosLayout />
		</PhotosHiddenProvider>
	)
}

// Photos shell: mirrors the Files layout (title row, sidebar column, actions bar
// above the listing outlet) so the two system apps feel like siblings.
function PhotosLayout() {
	const {t} = useTranslation()
	const {pathname} = useLocation()
	const isMobile = useIsMobile()
	const barDrop = useBarDrop()
	const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false)

	// One subscription for the whole Photos surface: refetches on any change
	usePhotosEvents()

	// Whether there is a basemap, asked as Photos opens rather than as the map
	// does: the device's answer can wait on the planet's host (see umbreld's
	// map-tiles.ts), and the map can't be made before it. Held for as long as
	// Photos is open, for the map and the inspector's; nothing here reads it,
	// so its answer re-renders nothing
	trpcReact.photos.map.basemap.useQuery(undefined, {staleTime: Infinity, notifyOnChangeProps: []})

	// Close the mobile sidebar on navigation
	useEffect(() => {
		setIsMobileSidebarOpen(false)
	}, [pathname])

	return (
		<PhotosViewProvider>
			<PhotosSelectionProvider>
				{/* One token query for every thumbnail on the surface */}
				<HttpUrlAuthorizerProvider>
					<TitleRow isMobile={isMobile} openSidebar={() => setIsMobileSidebarOpen(true)} />
					<ErrorBoundary FallbackComponent={ErrorBoundaryCardFallback}>
						{/* minmax(0,…): a fr column's implicit min is its content's
						    min-content, so a crowded actions bar would push the whole
						    column past the sheet's edge instead of compressing */}
						<div className='mt-[-0.5rem] grid grid-cols-1 lg:grid-cols-[224px_minmax(0,1fr)] phone-side:mt-0'>
							{/* Sidebar */}
							{isMobile ? (
								<MobileSidebarWrapper
									isOpen={isMobileSidebarOpen}
									onClose={() => setIsMobileSidebarOpen(false)}
									label={t('photos-sidebar.navigation')}
								>
									{/* The list runs on beneath the dock and clears it at the end of its scroll */}
									<Sidebar className='min-h-0 flex-1' end={<DockSpacer />} />
								</MobileSidebarWrapper>
							) : (
								// Above the listing: the map runs on beneath it
								<Sidebar className='relative z-10 h-[calc(100vh-176px)]' />
							)}

							{/* Files dropped anywhere on the pane upload into the library */}
							<UploadDropZone>
								{/* The bar rests --umbrel-photos-drop below its pinned place until
								    the listing scrolls; the listing's scroll timeline is scoped
								    here so the bar, its sibling, can follow it */}
								<div
									className='umbrel-photos-column flex flex-col gap-3 lg:gap-3'
									style={{['--umbrel-photos-drop' as string]: `${barDrop}px`}}
								>
									<ActionsBar onOpenSidebar={isMobile ? () => setIsMobileSidebarOpen(true) : undefined} />
									{/* Renders the listing for the current section */}
									<Outlet />
								</div>
							</UploadDropZone>
						</div>

						{/* Lazy loaded dialogs, opened via ?dialog=photos-source / photos-add-source / photos-create-album */}
						<Suspense>
							<SourceDetailsDialog />
						</Suspense>
						<Suspense>
							<AddSourceDialog />
						</Suspense>
						<Suspense>
							<CreateAlbumDialog />
						</Suspense>
						<Suspense>
							<RenameAlbumDialog />
						</Suspense>
						{/* Who an album, or the whole library, is shared with */}
						<Suspense>
							<ShareAlbumDialog />
						</Suspense>
						<Suspense>
							<ShareLibraryDialog />
						</Suspense>
						{/* Asks before people are merged (see confirmMerge) */}
						<Suspense>
							<MergeDialog />
						</Suspense>
						{/* Asked through confirmHidePhotos */}
						<Suspense>
							<HidePhotosDialog />
						</Suspense>
						{/* Asked through confirmUnmerge */}
						<Suspense>
							<UnmergeDialog />
						</Suspense>
						<Viewer />
					</ErrorBoundary>
				</HttpUrlAuthorizerProvider>
			</PhotosSelectionProvider>
		</PhotosViewProvider>
	)
}

// The lightbox is told which item to show by the URL, and a link or a reload
// can bring one to Hidden while it is locked: nothing of Hidden opens then
function Viewer() {
	const inHidden = useParams().section === 'hidden'
	const {unlocked} = usePhotosHidden()
	if (inHidden && !unlocked) return null
	return (
		<Suspense>
			<ItemViewer />
		</Suspense>
	)
}
