import {Album, Check, CircleMinus, Download, Eye, EyeOff, Heart, Plus, RotateCcw, Trash2, UserX} from 'lucide-react'
import {
	createContext,
	useContext,
	useLayoutEffect,
	useMemo,
	useRef,
	useState,
	type ComponentType,
	type RefObject,
} from 'react'
import {useTranslation} from 'react-i18next'
import {useNavigate, useParams} from 'react-router-dom'

import {DarkTooltip} from '@/components/ui/dark-tooltip'
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {PillButton, PillButtonGroup, PillButtonGroupItem} from '@/components/ui/edge-controls'
import {toast} from '@/components/ui/toast'
import {useListing} from '@/features/photos/components/listing/use-listing'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {AlbumMenuLabel} from '@/features/photos/components/sharing/album-menu-label'
import {useKeptNotice, useNotRemovedNotice} from '@/features/photos/components/sharing/use-shared-items'
import {useDownloadItems, useItemActions} from '@/features/photos/hooks/use-items'
import {useAlbumActions, useAlbums} from '@/features/photos/hooks/use-library'
import {usePeopleActions} from '@/features/photos/hooks/use-people'
import {useLargerText} from '@/hooks/use-accessibility'
import {cn} from '@/lib/utils'
import {useConfirmation} from '@/providers/confirmation/use-confirmation'
import {useLinkToDialog} from '@/utils/dialog'
import {formatNumberI18n} from '@/utils/number'
import {useBreakpoint} from '@/utils/tw'

// What the actions bar offers while items are selected: add to an album (in
// an album: remove from it; on a person's page also "Not this person"),
// favorite, download, hide, delete — in Hidden, unhide, download and delete;
// in Deleted, restore and delete for good — and Done. Deleting for good asks
// first; the rest just happen. Actions that leave the items in place (favorite,
// download) keep the selection — Done ends it — while the others end it
// themselves. They wait while a Select all is still gathering the view.
// Below xl the actions share one pill as icons with tooltips (with labels
// they would not fit a 1024px window, and on a phone they would crowd the
// count out); with larger text, below 2xl. From there up they have their
// labels wherever those fit `bar`, the actions bar, with the count whole
// beside them: six labels in German or Greek are more than a 1280px window
// holds, and there the icons stay.
export function SelectionActions({
	inDeleted,
	inHidden,
	bar,
}: {
	inDeleted: boolean
	inHidden: boolean
	bar: RefObject<HTMLElement | null>
}) {
	const {t, i18n} = useTranslation()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	const confirm = useConfirmation()
	const breakpoint = useBreakpoint()
	const largerText = useLargerText()
	const roomy = breakpoint === '2xl' || (breakpoint === 'xl' && largerText === 0)
	// Whether they fit is asked of the labelled pills themselves: `sizer` is
	// that face of the bar laid out unseen, at its widest, and what it
	// measures holds for any language and any text size
	const sizer = useRef<HTMLDivElement>(null)
	const [fits, setFits] = useState(true)
	useLayoutEffect(() => {
		const labelled = sizer.current
		const within = bar.current
		if (!labelled || !within) return
		const measure = () => {
			const {paddingLeft, paddingRight} = getComputedStyle(within)
			const room = within.clientWidth - parseFloat(paddingLeft) - parseFloat(paddingRight)
			setFits(labelled.getBoundingClientRect().width <= room)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(labelled)
		observer.observe(within)
		return () => observer.disconnect()
	}, [roomy, bar])
	const form: Form = roomy && fits ? 'labelled' : 'icon'
	const {ids, done, selectingAll} = usePhotosSelection()
	const {albumId, personId} = useParams()
	const {removeFromPerson} = usePeopleActions()
	const {setFavorite, setHidden, deleteItems, restoreItems, deletePermanently} = useItemActions()
	const download = useDownloadItems()
	const {addToAlbum, removeFromAlbum} = useAlbumActions()
	const {data: albums} = useAlbums({enabled: !inDeleted && !inHidden && !albumId})
	const keptNotice = useKeptNotice()
	const notRemoved = useNotRemovedNotice()
	// The selected items themselves, from the list on screen (the same query,
	// so nothing is fetched twice), for what favoriting them should do
	const {items} = useListing()
	// … which is only known of the ones the list holds: with none of them in
	// it, "every one a favorite" would be true of nothing at all
	const allFavorites = useMemo(() => {
		const selected = items.filter((item) => ids.has(item.id))
		return selected.length > 0 && selected.every((item) => item.isFavorite)
	}, [items, ids])
	const count = ids.size
	const formattedCount = formatNumberI18n({n: count, showDecimals: false, locale: i18n.language})
	const list = () => [...ids]
	const failed = () => toast.error(t('photos-selection.failed'), {area: 'photos'})

	// The heart pops when the user favorites, not whenever it happens to be
	// filled: armed by the click, disarmed as soon as the selection isn't all favorites
	const [pop, setPop] = useState(false)
	if (pop && !allFavorites) setPop(false)
	const favorite = () => {
		setPop(!allFavorites)
		return setFavorite({ids: list(), favorite: !allFavorites}).catch(failed)
	}
	const save = () => download(list()).catch(failed)
	const add = (albumId: string) => addToAlbum({id: albumId, ids: list()}).then(done).catch(failed)
	const removeFromThisAlbum = () =>
		removeFromAlbum({id: albumId!, ids: list()})
			.then(({stayed}) => {
				done()
				notRemoved(stayed)
			})
			.catch(failed)
	const hide = () => setHidden({ids: list(), hidden: true}).then(done).catch(failed)
	const unhide = () => setHidden({ids: list(), hidden: false}).then(done).catch(failed)
	// A delete or a restore carries on past what the server cannot move (a
	// photo in a read-only cloud folder, say): done all the same, and told how
	// many were left where they were
	const leftBehind = (failed: string[]) =>
		formatNumberI18n({n: failed.length, showDecimals: false, locale: i18n.language})
	const notDeleted = ({failed, kept = 0}: {failed: string[]; kept?: number}) => {
		done()
		// Delete is of one's own photos: what others share stays, and is said to
		keptNotice(kept)
		if (failed.length === 0) return
		toast.error(t('photos-selection.not-deleted', {count: failed.length, formattedCount: leftBehind(failed)}), {
			area: 'photos',
		})
	}
	const notRestored = ({failed}: {failed: string[]}) => {
		done()
		if (failed.length === 0) return
		toast.error(t('photos-selection.not-restored', {count: failed.length, formattedCount: leftBehind(failed)}), {
			area: 'photos',
		})
	}
	const notThisPerson = () => removeFromPerson({id: personId!, ids: list()}).then(done).catch(failed)
	const remove = () => deleteItems({ids: list()}).then(notDeleted).catch(failed)
	const restore = () => restoreItems({ids: list()}).then(notRestored).catch(failed)
	const purge = async () => {
		const ok = await confirm({
			title: t('photos-selection.delete-permanently-title', {count, formattedCount}),
			message: t('photos-selection.delete-permanently-message', {count}),
			actions: [
				{label: t('photos-item.delete-permanently'), value: 'delete', variant: 'destructive'},
				{label: t('cancel'), value: 'cancel', variant: 'default'},
			],
		}).then(
			(result) => result.actionValue === 'delete',
			() => false,
		)
		if (!ok) return
		deletePermanently({ids: list()}).then(notDeleted).catch(failed)
	}

	// Nothing to act on — or not all of it yet: a Select all is still loading
	// the rest of the view, and an action now would take only what has arrived
	const none = count === 0 || selectingAll
	const actions = inDeleted ? (
		<>
			<ActionPill icon={RotateCcw} label={t('photos-item.restore')} disabled={none} onClick={restore} />
			<ActionPill icon={Trash2} label={t('photos-item.delete-permanently')} disabled={none} onClick={purge} />
		</>
	) : inHidden ? (
		<>
			<ActionPill icon={Eye} label={t('photos-item.unhide')} disabled={none} onClick={unhide} />
			<ActionPill icon={Download} label={t('photos-item.download')} disabled={none} onClick={save} />
			<ActionPill icon={Trash2} label={t('photos-item.delete')} disabled={none} onClick={remove} />
		</>
	) : (
		<>
			{albumId ? (
				<ActionPill
					icon={CircleMinus}
					label={t('photos-item.remove-from-album')}
					disabled={none}
					onClick={removeFromThisAlbum}
				/>
			) : (
				<DropdownMenu>
					<DropdownMenuTrigger asChild>
						<ActionPill icon={Album} label={t('photos-item.add-to-album')} disabled={none} />
					</DropdownMenuTrigger>
					<DropdownMenuContent align='end'>
						<DropdownMenuItem onSelect={() => navigate(linkToDialog('photos-create-album'))}>
							<Plus className='mr-2 size-4' />
							{t('photos-selection.new-album')}
						</DropdownMenuItem>
						{albums && albums.length > 0 && <DropdownMenuSeparator />}
						{albums?.map((album) => (
							<DropdownMenuItem key={album.id} onSelect={() => add(album.id)}>
								<AlbumMenuLabel album={album} />
							</DropdownMenuItem>
						))}
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{personId && (
				<ActionPill icon={UserX} label={t('photos-people.not-this-person')} disabled={none} onClick={notThisPerson} />
			)}
			<ActionPill
				icon={Heart}
				label={allFavorites ? t('photos-item.unfavorite') : t('photos-item.favorite')}
				swap={{labels: [t('photos-item.favorite'), t('photos-item.unfavorite')], active: allFavorites ? 1 : 0}}
				disabled={none}
				onClick={favorite}
				className={cn(
					'[&>svg]:fill-current [&>svg]:transition-[fill-opacity] [&>svg]:duration-200 motion-reduce:[&>svg]:transition-none',
					allFavorites ? '[&>svg]:[fill-opacity:1]' : '[&>svg]:[fill-opacity:0]',
					allFavorites && pop && 'motion-safe:[&>svg]:animate-[umbrel-photos-pop_300ms_ease-out]',
				)}
			/>
			<ActionPill icon={Download} label={t('photos-item.download')} disabled={none} onClick={save} />
			<ActionPill icon={EyeOff} label={t('photos-item.hide')} disabled={none} onClick={hide} />
			<ActionPill icon={Trash2} label={t('photos-item.delete')} disabled={none} onClick={remove} />
		</>
	)
	// On a phone even Done is a glyph — the count would be crowded out again —
	// and the shared pill's icons stand shoulder to shoulder, each as wide as
	// it is tall: five of them at a desktop's spacing would take the count's
	// words on a narrow phone (see ActionPill for what a finger gets instead)
	const phone = breakpoint === 'sm'
	return (
		<FormContext value={form}>
			{form === 'icon' ? <PillButtonGroup className='max-md:gap-0'>{actions}</PillButtonGroup> : actions}
			{phone ? (
				<PillButton icon={Check} aria-label={t('done')} onClick={done} />
			) : (
				<PillButton icon={Check} onClick={done}>
					{t('done')}
				</PillButton>
			)}
			{/* The sizer: the bar as it would stand with labels, the count beside
			    them as the bar sets it (see its SelectionCount), with room for a
			    selection in the thousands */}
			{roomy && (
				<div ref={sizer} inert aria-hidden className='invisible absolute end-0 top-0 flex w-max items-center gap-3'>
					<span className='text-17 font-semibold -tracking-2'>
						<Widest
							labels={[
								t('photos-selection.none'),
								t('photos-selection.count', {
									count: SIZED_FOR,
									formattedCount: formatNumberI18n({n: SIZED_FOR, showDecimals: false, locale: i18n.language}),
								}),
							]}
						/>
					</span>
					<div className='flex items-center gap-2'>
						<FormContext value='sizer'>{actions}</FormContext>
						<PillButton icon={Check}>{t('done')}</PillButton>
					</div>
				</div>
			)}
		</FormContext>
	)
}

// How the actions stand in the bar: each its own labelled pill, icons in a
// shared one, or (unseen) the labelled pills at their widest, to be measured
type Form = 'labelled' | 'icon' | 'sizer'
const FormContext = createContext<Form>('icon')
// The selection the sizer leaves the count room for
const SIZED_FOR = 8888

// Labels laid over one another: as wide as the widest of them
function Widest({labels}: {labels: string[]}) {
	return (
		<span className='grid'>
			{labels.map((label, index) => (
				<span key={index} className='col-start-1 row-start-1 whitespace-nowrap'>
					{label}
				</span>
			))}
		</span>
	)
}

// Two labels for one control, crossfading in place; the control's width
// eases from one label's to the other's, so its neighbours slide over
// rather than jump. Measured from the labels themselves, so it holds for
// any translation.
function SwapLabel({labels, active}: {labels: [string, string]; active: 0 | 1}) {
	const first = useRef<HTMLSpanElement>(null)
	const second = useRef<HTMLSpanElement>(null)
	const [width, setWidth] = useState<number>()
	const [one, two] = labels
	useLayoutEffect(() => {
		setWidth((active === 0 ? first : second).current?.offsetWidth)
	}, [active, one, two])
	return (
		<span
			className='relative block h-[1lh] transition-[width] duration-200 ease-out motion-reduce:transition-none'
			style={{width}}
		>
			{labels.map((label, index) => (
				<span
					key={index}
					ref={index === 0 ? first : second}
					aria-hidden={index !== active}
					className={cn(
						'absolute top-0 left-0 whitespace-nowrap transition-opacity duration-200 motion-reduce:transition-none',
						index !== active && 'opacity-0',
					)}
				>
					{label}
				</span>
			))}
		</span>
	)
}

// An action: its own labelled pill, or an icon with a tooltip in the shared
// one. `swap` is for a label that turns into another (the accessible name
// and the tooltip are `label`, the one that holds now). The sizer's is the
// pill alone, as wide as it gets, and does nothing. Under a finger an icon
// answers over the whole height of the shared pill, not only its own 32px:
// its neighbours stand against its sides, so that is where it can grow.
function ActionPill({
	icon,
	label,
	swap,
	className,
	ref,
	...props
}: React.ComponentProps<'button'> & {
	icon: ComponentType<{className?: string}>
	label: string
	swap?: {labels: [string, string]; active: 0 | 1}
}) {
	const form = useContext(FormContext)
	if (form === 'sizer') return <PillButton icon={icon}>{swap ? <Widest labels={swap.labels} /> : label}</PillButton>
	if (form === 'labelled')
		return (
			<PillButton ref={ref} icon={icon} aria-label={swap ? label : undefined} className={className} {...props}>
				{swap ? <SwapLabel {...swap} /> : label}
			</PillButton>
		)
	return (
		<DarkTooltip label={label} side='bottom'>
			<PillButtonGroupItem
				ref={ref}
				icon={icon}
				aria-label={label}
				className={cn(
					'relative min-w-9 max-md:min-w-8 pointer-coarse:after:absolute pointer-coarse:after:inset-x-0 pointer-coarse:after:-inset-y-1.5',
					className,
				)}
				{...props}
			/>
		</DarkTooltip>
	)
}
