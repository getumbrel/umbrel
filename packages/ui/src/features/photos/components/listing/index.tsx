import {Plus, Upload} from 'lucide-react'
import {useEffect, useMemo, useRef, useState, type ReactNode} from 'react'
import {createPortal} from 'react-dom'
import {useTranslation} from 'react-i18next'
import {TbLoader} from 'react-icons/tb'
import {useNavigate, useParams} from 'react-router-dom'

import {PillButton} from '@/components/ui/edge-controls'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {sectionLabel} from '@/features/photos/components/actions-bar/view-line'
import {CollectionsListing} from '@/features/photos/components/collections'
import {useHiddenStatus, usePhotosHidden} from '@/features/photos/components/hidden-context'
import {EmptyScreen, GhostGrid} from '@/features/photos/components/listing/empty-screen'
import {HiddenLock} from '@/features/photos/components/listing/hidden-lock'
import {HostSlot, useStableHost} from '@/features/photos/components/listing/stable-host'
import {ListingSurface, type Frame} from '@/features/photos/components/listing/surface'
import {TimelineGrid} from '@/features/photos/components/listing/timeline-grid'
import {
	hiddenListKey,
	isLibraryQueryable,
	listingScreen,
	useListing,
	useRouteFilter,
	type Listing,
} from '@/features/photos/components/listing/use-listing'
import {
	HIDDEN_PEOPLE_HEIGHT,
	HIDDEN_PEOPLE_LEAVES_MS,
	HiddenPeople,
} from '@/features/photos/components/people/hidden-people'
import {understoodChips} from '@/features/photos/components/search/plan'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {LevelStage} from '@/features/photos/components/timeline-cards/level-stage'
import {useLibraryLevels} from '@/features/photos/components/timeline-cards/use-library-levels'
import {usePhotosView} from '@/features/photos/components/view-context'
import {isCollectionSection, isFilterSection, sectionPath} from '@/features/photos/constants'
import {sansMine, useItems} from '@/features/photos/hooks/use-items'
import {useAlbums, useLibraryStatus} from '@/features/photos/hooks/use-library'
import {useHiddenPeople, usePerson} from '@/features/photos/hooks/use-people'
import {usePhotoSources} from '@/features/photos/hooks/use-photo-sources'
import {useSearchNote} from '@/features/photos/hooks/use-search'
import {useAccounts} from '@/features/photos/hooks/use-sharing'
import {useUpload} from '@/features/photos/hooks/use-upload'
import {SearchChips} from '@/features/search/search-chips'
import {trpcReact} from '@/trpc/trpc'
import {useLinkToDialog} from '@/utils/dialog'

export function PhotosListing() {
	const {section} = useParams()
	if (isCollectionSection(section)) return <CollectionsListing kind={section} />
	if (section === 'hidden') return <Hidden />
	return <Timeline />
}

// Hidden's page: its timeline once it is unlocked, and until then the lock —
// or, with nothing hidden, the empty screen any section has, since there is
// nothing to keep behind a password. Which of the two is all a locked page
// knows of what is hidden (never how many), and the list itself is not asked
// for before the password (see useItems).
function Hidden() {
	const filter = useRouteFilter()
	const {unlocked, lock, setPerson} = usePhotosHidden()
	const {data: status} = useHiddenStatus()
	// Every view starts whole: come back to, Hidden is all of it again
	useEffect(() => () => setPerson(undefined), [setPerson])
	// Locked, nothing of a search made in it is left in the field either
	const {clear, setOpen} = usePhotosView().search
	useEffect(() => {
		if (unlocked) return
		clear()
		setOpen(false)
	}, [unlocked, clear, setOpen])
	// The server locks Hidden on its own in time: its refusal of the list is
	// the lock coming back
	const {error} = useItems(filter)
	const refused = unlocked && error?.data?.code === 'FORBIDDEN'
	useEffect(() => {
		if (refused) lock()
	}, [refused, lock])

	if (unlocked) return <Timeline />
	return (
		// (As the timeline's own surface is, so the page doesn't shift as it unlocks)
		<ListingSurface bleed>
			{(frame) =>
				status === undefined ? (
					<div className='relative isolate flex h-full items-center justify-center' style={{paddingTop: frame.inset}}>
						<GhostGrid />
						<TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />
					</div>
				) : status.hasItems ? (
					<HiddenLock frame={frame} />
				) : (
					<Empty understood={undefined} frame={frame} />
				)
			}
		</ListingSurface>
	)
}

function Timeline() {
	const {t} = useTranslation()
	const {data: indexingState, isLoading: isLoadingState} = useLibraryStatus()
	const libraryQueryable = isLibraryQueryable(indexingState?.phase)
	// Whatever answers the view — the timeline's pages, or a search's ranked
	// results — with the last answer held up while a search is refining: the
	// grid narrows in steps rather than blinking through a spinner on every
	// applied keystroke
	const {
		mode,
		filter,
		items,
		total,
		isLoading,
		hasMore,
		before,
		loadMore,
		loadAll,
		moments,
		answer,
		pending,
		held,
		understood,
	} = useListing({
		enabled: libraryQueryable,
		owner: true,
	})
	// Results in order of relevance are one section, named by the bar
	const ranked = useMemo(
		() => (mode === 'ranked' ? {title: t('photos-search.best-matches'), moments, answer, loadAll} : undefined),
		[mode, moments, answer, loadAll, t],
	)
	// Which of its screens the page is on (see listingScreen)
	const screen = listingScreen({
		phase: indexingState?.phase,
		statusLoading: isLoadingState,
		listing: {filter, items, isLoading},
	})
	// A new filter is a new list: remount so scroll position and row cache start
	// clean. A ranked search being refined is one list re-ranking: tiles that
	// stay keep their pixels and move to their new places. While a ranked
	// answer is awaited the list shown is still the one before it, so the grid
	// keeps describing that one (its key, its filter, its count) and is only
	// replaced once, when the answer lands.
	// Hidden narrowed to someone always hidden is the same list with fewer in it
	// (see hiddenListKey): their photos close ranks where they are. Unless the
	// list on screen was a stretch of the timeline the rail had jumped to, which
	// belongs to the list it was cut from: then it is a new one after all.
	const {person: narrowedTo} = usePhotosHidden()
	const narrowing = useRef({to: narrowedTo, tailed: false, lists: 0})
	if (narrowing.current.to !== narrowedTo) {
		if (narrowing.current.tailed) narrowing.current.lists++
		narrowing.current.to = narrowedTo
	}
	narrowing.current.tailed = before !== undefined
	// A timeline narrowed to its owner's photos, or widened again to what
	// others share into it (see useOnlyMine), is one list as well: the grid
	// stays, the photos both hold stay where they are, and the place in time
	// that was on screen still is (see "Whose photos" in TimelineGrid). The
	// list before is held up until the other arrives, and the grid describes
	// that one until then.
	const described = {
		listKey: ranked
			? 'ranked'
			: filter.hidden
				? `${hiddenListKey(filter)} ${narrowing.current.lists}`
				: sansMine(filter),
		filter,
		total,
	}
	const settled = useRef(described)
	const reowning = held && settled.current.listKey === described.listKey
	if (!pending && !reowning) settled.current = described
	const grid = pending || reowning ? settled.current : described
	// … unless what is on screen is a stretch of the timeline a jump put there
	// (see use-seek.ts): that is the other list's own, with nothing to carry
	// across, and the grid opens anew like any other list's
	const {tail} = usePhotosView()
	const opened = useRef({mine: filter.mine, times: 0})
	if (opened.current.mine !== filter.mine) {
		opened.current = {mine: filter.mine, times: opened.current.times + (tail ? 1 : 0)}
	}
	const gridKey = `${grid.listKey}:${opened.current.times}`
	// Hidden opens with who is always hidden, above what is hidden. The row is
	// drawn once and stays as it is while the photos under it change (a face in
	// it narrows Hidden to that person): each of the screens below only gives
	// it its place (see useStableHost).
	// Until it is known who that is, Hidden is still loading: a row arriving
	// after the photos would push them down. And once the last of them is gone
	// the row is kept for as long as that face takes to leave (see HiddenPeople),
	// after which the photos rise into its place.
	const inHidden = useParams().section === 'hidden'
	const hiddenPeople = useHiddenPeople()
	const anyoneHidden = hiddenPeople.people.length > 0
	const alwaysHidden = useLingering(anyoneHidden, HIDDEN_PEOPLE_LEAVES_MS)
	const isLoadingPeople = inHidden && hiddenPeople.isLoading
	const host = useStableHost()
	const header =
		inHidden && alwaysHidden
			? {node: <HostSlot host={host} className='h-full' />, height: HIDDEN_PEOPLE_HEIGHT, chose: narrowedTo}
			: undefined
	// … which on a screen that does not scroll is where a grid would have it
	const under = (frame: Frame) => (header ? {...frame, inset: frame.inset + header.height} : frame)
	const headed = (frame: Frame) =>
		header && (
			<div className='absolute inset-x-0 z-10' style={{top: frame.inset, height: header.height}}>
				{header.node}
			</div>
		)
	// The Library itself is three levels of one timeline: its years and its
	// months as cards, and this grid as its days (see LevelStage). The list is
	// held here whichever is up, so the count, the lightbox and a grid come
	// back to all find it as it was.
	const levels = useLibraryLevels()
	const gridProps = {
		items,
		total: grid.total,
		filter: grid.filter,
		hasMore,
		before,
		loadMore,
		header,
		inDeleted: filter.deleted === true,
		inHidden: filter.hidden === true,
		ranked,
		headersFollowZoom: levels.here,
		footer:
			indexingState?.phase === 'degraded' ? (
				<DegradedFooter completed={indexingState.completed} total={indexingState.total} />
			) : undefined,
	}

	return (
		// Edge to edge below lg, like iOS Photos' grid (see ListingSurface)
		<ListingSurface bleed>
			{(frame) => (
				<>
					{header && createPortal(<HiddenPeople />, host)}
					{screen === 'indexing' ? (
						<Indexing frame={frame} />
					) : screen === 'loading' || isLoadingPeople ? (
						<div
							className='relative isolate flex h-full items-center justify-center'
							style={{paddingTop: under(frame).inset}}
						>
							{headed(frame)}
							<GhostGrid />
							<TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />
						</div>
					) : screen === 'empty' ? (
						<div className='relative h-full'>
							{headed(frame)}
							{/* (Centred as it will be once a row on its way out has gone, not moved then) */}
							<Empty understood={understood} frame={anyoneHidden ? under(frame) : frame} />
						</div>
					) : levels.applies && !ranked ? (
						<LevelStage
							frame={frame}
							filter={grid.filter}
							grid={({key, arriveAt, arriveBy, onReady}) => (
								<TimelineGrid
									key={`${gridKey}:${key}`}
									{...gridProps}
									frame={frame}
									arriveAt={arriveAt}
									arriveBy={arriveBy}
									onReady={onReady}
								/>
							)}
						/>
					) : (
						<TimelineGrid key={gridKey} {...gridProps} frame={under(frame)} />
					)}
				</>
			)}
		</ListingSurface>
	)
}

// True while `value` is, and for `ms` after: what is leaving is given the time to
function useLingering(value: boolean, ms: number) {
	const [held, setHeld] = useState(value)
	if (value && !held) setHeld(true)
	useEffect(() => {
		if (value || !held) return
		const timer = setTimeout(() => setHeld(false), ms)
		return () => clearTimeout(timer)
	}, [value, held, ms])
	return value || held
}

// Where Photos.app puts its iCloud status: a quiet line after the last row,
// read only once you've scrolled past everything that did prepare.
function DegradedFooter({completed, total}: {completed?: number; total?: number}) {
	const {t} = useTranslation()
	const failed = completed !== undefined && total !== undefined ? total - completed : 0
	return (
		<p className='text-12 text-white/40'>
			{failed > 0 ? t('photos-degraded.footer', {count: failed}) : t('photos-degraded.description')}
		</p>
	)
}

function Indexing({frame}: {frame: Frame}) {
	const {t} = useTranslation()
	return (
		<div
			className='relative isolate flex h-full flex-col items-center justify-center gap-2 p-6 text-center'
			style={{paddingTop: frame.inset}}
		>
			<GhostGrid />
			<TbLoader className='size-6 animate-spin opacity-50 shadow-xs' />
			<p className='text-13 text-white/50'>{t('photos-indexing.description')}</p>
		</div>
	)
}

// Nothing to show. Each way into an empty screen gets its own words and its
// own way forward: a search that found nothing says what it looked for —
// the words, where (a person's photos, an album), and what it read out of
// them as filters — and offers the ways out: the same words in the whole
// library when the view was narrower than that, or no search at all; a
// person's page with nothing left explains itself; an empty
// album offers to fill it — the way in is picking items from the library —
// unless that is already under way; the media sections invite the first
// upload; Favorites teaches the gesture, and Hidden and Deleted simply explain
// themselves — none of them needs a button. Hints that name a gesture use the
// one the device has: no drag and drop on touch, no tapping with a mouse. A phone source
// fills from the phone, so its screen points there instead of at the picker.
function Empty({understood, frame}: {understood: Listing['understood']; frame: Frame}) {
	const {t} = useTranslation()
	const selection = usePhotosSelection()
	const {search} = usePhotosView()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	const {sources} = usePhotoSources()
	const {account} = useAccounts()
	const isTouch = useIsTouchDevice()
	// An album or source with nothing in it, as opposed to a search that finds
	// nothing there — from the route, not the filter (a search token also
	// fills albumIds/sourceIds)
	const {section, sourceId, albumId: routeAlbumId, personId} = useParams()
	const searchNote = useSearchNote(search.appliedText !== '')
	const albumId = search.active ? undefined : routeAlbumId
	const source = search.active ? undefined : sources.find(({id}) => id === sourceId)
	// The view a search was made in, when it is narrower than the library
	const person = usePerson(personId)
	// Someone merged into another person, or left without a photo, from
	// another window has no page any more: back to People, and Back does not
	// return here. Only once both lists have been read and neither holds
	// them: a list that could not be read says nothing of who is in it.
	const shown = trpcReact.photos.people.list.useQuery({hidden: false}, {enabled: personId !== undefined})
	const hidden = trpcReact.photos.people.list.useQuery({hidden: true}, {enabled: personId !== undefined})
	const gone =
		personId !== undefined &&
		!search.active &&
		shown.isSuccess &&
		hidden.isSuccess &&
		![...shown.data, ...hidden.data].some(({id}) => id === personId)
	useEffect(() => {
		if (gone) navigate(sectionPath('people'), {replace: true})
	}, [gone, navigate])
	const {data: albums} = useAlbums({enabled: routeAlbumId !== undefined})
	const searchedView = routeAlbumId
		? albums?.find(({id}) => id === routeAlbumId)?.name
		: sourceId
			? sources.find(({id}) => id === sourceId)?.name
			: isFilterSection(section) && section !== 'all'
				? sectionLabel(section, t)
				: undefined

	let title: string
	let description: string | undefined
	let actions: ReactNode = null
	// What Search read out of the words as filters, shown under a search that
	// found nothing: usually the reason ("2019" taken as a date) is right there
	let chips: ReactNode = null
	if (search.active) {
		const words = search.appliedText
		title = !words
			? t('photos-search.no-results-title')
			: personId
				? person?.name
					? t('photos-search.no-match-person-title', {name: person.name, query: words})
					: t('photos-search.no-match-unnamed-person-title', {query: words})
				: searchedView
					? t('photos-search.no-match-in-title', {view: searchedView, query: words})
					: t('photos-search.no-match-title', {query: words})
		// Why there may yet be something: the models are still loading, or
		// have not read the whole library
		if (words && searchNote) description = searchNote.text
		const read = understoodChips(understood?.chips ?? []).map(({chip}) => chip)
		if (read.length > 0)
			chips = (
				<div className='mt-2 flex flex-wrap items-center justify-center gap-2'>
					<span className='text-12 text-white/40'>{t('photos-search.understood-as')}</span>
					<SearchChips chips={read} />
				</div>
			)
		actions = (
			<>
				{/* The words may well be in the library, just not in this corner of it */}
				{words && (personId || searchedView) && (
					<PillButton className='backdrop-blur-sm' onClick={search.widen}>
						{t('photos-search.search-library')}
					</PillButton>
				)}
				<PillButton className='backdrop-blur-sm' onClick={search.clear}>
					{t('photos-search.clear')}
				</PillButton>
			</>
		)
	} else if (personId) {
		title = t('photos-people.person-empty-title')
		description = t('photos-people.person-empty-description')
	} else if (albumId) {
		title = t('photos-album.empty-title')
		description = t('photos-album.empty-description')
		actions = selection.pickingFor ? null : (
			<PillButton icon={Plus} className='backdrop-blur-sm' onClick={() => selection.pickFor(albumId)}>
				{t('photos-album.add-items')}
			</PillButton>
		)
	} else if (source) {
		title = t('photos-empty.source-title')
		if (source.type === 'iphone') {
			description = t('photos-empty.source-iphone-description')
		} else if (source.type === 'android') {
			description = t('photos-empty.source-android-description')
		} else if (source.type === 'account') {
			description = t('photos-empty.source-account-description', {name: account(source.accountId ?? '').name})
		} else {
			description = t('photos-empty.source-umbrel-description')
			actions = <UploadPill />
		}
	} else if (section === 'hidden') {
		title = t('photos-empty.hidden-title')
		description = t('photos-empty.hidden-description')
	} else if (section === 'deleted') {
		title = t('photos-empty.deleted-title')
		description = t('photos-empty.deleted-description')
	} else if (section === 'favorites') {
		title = t('photos-empty.favorites-title')
		description = isTouch ? t('photos-empty.favorites-description') : t('photos-empty.favorites-description-pointer')
	} else {
		title =
			section === 'videos'
				? t('photos-empty.videos-title')
				: section === 'live-photos'
					? t('photos-empty.live-photos-title')
					: section === 'panoramas'
						? t('photos-empty.panoramas-title')
						: section === 'screenshots'
							? t('photos-empty.screenshots-title')
							: section === '360'
								? t('photos-empty.360-title')
								: t('photos-empty.library-title')
		description = isTouch ? t('photos-empty.library-description-touch') : t('photos-empty.library-description')
		actions = (
			<>
				<UploadPill />
				<PillButton
					icon={Plus}
					className='backdrop-blur-sm'
					onClick={() => navigate(linkToDialog('photos-add-source'))}
				>
					{t('photos-sources.add')}
				</PillButton>
			</>
		)
	}

	return <EmptyScreen frame={frame} title={title} description={description} chips={chips} actions={actions} />
}

// The actions bar's picker into the shared upload queue, but always with its
// word — on the empty screen it is the protagonist, not a toolbar squeeze
function UploadPill() {
	const {t} = useTranslation()
	const inputRef = useRef<HTMLInputElement>(null)
	const {upload} = useUpload()
	return (
		<>
			<input
				ref={inputRef}
				type='file'
				multiple
				accept='image/*,video/*'
				className='hidden'
				onChange={(event) => {
					if (event.target.files?.length) upload(event.target.files)
					event.target.value = ''
				}}
			/>
			<PillButton icon={Upload} className='backdrop-blur-sm' onClick={() => inputRef.current?.click()}>
				{t('photos-actions.upload')}
			</PillButton>
		</>
	)
}
