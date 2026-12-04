import {CircleCheck, Ellipsis, Plus, Search} from 'lucide-react'
import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useTranslation} from 'react-i18next'
import {useNavigate, useParams} from 'react-router-dom'

import {PillButton} from '@/components/ui/edge-controls'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {DeletedActions} from '@/features/photos/components/actions-bar/deleted-actions'
import {HiddenActions} from '@/features/photos/components/actions-bar/hidden-actions'
import {MapControls} from '@/features/photos/components/actions-bar/map-controls'
import {UploadButton} from '@/features/photos/components/actions-bar/upload-button'
import {useBarRoute} from '@/features/photos/components/actions-bar/use-bar-route'
import {useViewEmpty} from '@/features/photos/components/actions-bar/use-view-empty'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {useLibraryLevels} from '@/features/photos/components/timeline-cards/use-library-levels'
import {usePhotosView} from '@/features/photos/components/view-context'
import {useAlbums} from '@/features/photos/hooks/use-library'
import {usePeople} from '@/features/photos/hooks/use-people'
import {cn} from '@/lib/utils'
import {useLinkToDialog} from '@/utils/dialog'

// CircleCheck's ring sits inset within its viewBox, so at the pills' shared
// size-4 it reads a step smaller than its neighbours; drawn a touch larger
// it sits optically equal
export function SelectGlyph({className}: {className?: string}) {
	return <CircleCheck className={cn(className, 'size-[18px]')} />
}

// On phones the page's controls live in the title row, in the room to the
// right of "Photos" — as the desktop bar sits in the sheet's title row —
// so the row over the grid keeps only the date and the zoom steps. Nothing
// can be hovered, so selecting starts from a button here; while selecting,
// the selection's actions take the bar's row and these step aside. Every
// button is a glyph: upload, the tile's own circled check for select, search.
// They float over the page as the bar's do — over the map, which runs up
// beneath the row — so they are the same glass (.umbrel-photos-actions, whose
// scroll-pinned ride is lg-only, where these are hidden)
export function MobileActions({
	className,
	gridSelect = true,
}: {
	className?: string
	// Whether a grid's Select is among them. Not where this row is the bar's
	// own (a phone on its side, a tablet): there Select stands at the row's
	// start, before the Library's level control (see PhotosActionsBar)
	gridSelect?: boolean
}) {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	const selection = usePhotosSelection()
	const {search, mapControls} = usePhotosView()
	const reduceMotion = useReducedMotion() ?? false
	const {collection, isSources, isMap, inDeleted, inHidden, hasGrid, isTimeline} = useBarRoute()
	const isTouchDevice = useIsTouchDevice()
	const {albumId, sourceId, personId} = useParams()
	// Nobody to select on an empty People page
	const hasPeople = usePeople({enabled: collection === 'people'}).people.length > 0
	// … no second "Create album" over the one the empty Albums page offers,
	// and over a view with nothing in it only the search: the empty screen has
	// its own Upload and Add items, and there is nothing to select (see useViewEmpty)
	const noAlbums = useAlbums({enabled: collection === 'albums'}).data?.length === 0
	const empty = useViewEmpty()
	// … and nothing to select on the Library's cards: a year or a month is opened, not picked
	const {cards} = useLibraryLevels()

	return (
		<AnimatePresence initial={false}>
			{!selection.selecting && (
				<motion.div
					key='page'
					className={cn('umbrel-photos-actions flex items-center gap-2', className)}
					initial={reduceMotion ? false : {opacity: 0, y: -4}}
					animate={{opacity: 1, y: 0}}
					exit={reduceMotion ? undefined : {opacity: 0, y: -4}}
					transition={{duration: 0.2, ease: [0.215, 0.61, 0.355, 1]}}
				>
					{albumId && !empty.emptyScreen && (
						<PillButton icon={Plus} aria-label={t('photos-album.add')} onClick={() => selection.pickFor(albumId)} />
					)}
					{sourceId && (
						<PillButton
							icon={Ellipsis}
							aria-label={t('photos-source.manage')}
							onClick={() => navigate(linkToDialog('photos-source', {id: sourceId}))}
						/>
					)}
					{isTimeline && !sourceId && !personId && !inHidden && !empty.emptyScreen && <UploadButton iconOnly />}
					{/* Hidden, once unlocked (it has no grid before): the way to lock it again */}
					{inHidden && hasGrid && <HiddenActions iconOnly />}
					{/* The map's zoom, its way back to everything and its list, beside the search */}
					{isMap && mapControls && <MapControls controls={mapControls} compact />}
					{inDeleted && <DeletedActions iconOnly />}
					{/* The same circled check a tile wears when selected — the row
					    stays a clean run of glyphs. For fingers only: under a pointer
					    every tile offers its own circle, and a drag draws a box, as on
					    the desktop, whose bar has no such button either. In a narrow
					    window a mouse also brings the zoom steps to this row, and has
					    no room to spare for a button it doesn't need. People are
					    selected from here under a pointer too. */}
					{((gridSelect && hasGrid && isTouchDevice && !empty.bare && !cards) ||
						(collection === 'people' && hasPeople)) && (
						<PillButton icon={SelectGlyph} aria-label={t('photos-selection.select')} onClick={selection.start} />
					)}
					{collection === 'albums' && !noAlbums && (
						<PillButton
							icon={Plus}
							aria-label={t('photos-actions.create-album')}
							onClick={() => navigate(linkToDialog('photos-create-album'))}
						/>
					)}
					{isSources && (
						<PillButton
							icon={Plus}
							aria-label={t('photos-sidebar.add-source')}
							onClick={() => navigate(linkToDialog('photos-add-source'))}
						/>
					)}
					{/* Opens the title-row search (MobileSearch in PhotosLayout). Hidden's, once it is unlocked */}
					{(!inHidden || hasGrid) && (
						<PillButton icon={Search} aria-label={t('photos-actions.search')} onClick={() => search.setOpen(true)} />
					)}
				</motion.div>
			)}
		</AnimatePresence>
	)
}
