import * as DropdownMenuPrimitive from '@radix-ui/react-dropdown-menu'
import {Check, ChevronDown} from 'lucide-react'
import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useRef} from 'react'
import {useTranslation} from 'react-i18next'
import {useNavigate, useParams} from 'react-router-dom'

import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {contextMenuClasses, dropdownClasses} from '@/components/ui/shared/menu'
import {useBarRoute} from '@/features/photos/components/actions-bar/use-bar-route'
import {AvatarStack, useAccountNames} from '@/features/photos/components/sharing/avatar-stack'
import {useLeaveAlbum} from '@/features/photos/components/sharing/use-leave'
import {useAlbums, type Album} from '@/features/photos/hooks/use-library'
import {albumOthers, useAccounts, useMe, useOnlyMine, useSharers} from '@/features/photos/hooks/use-sharing'
import {cn} from '@/lib/utils'
import {AccountAvatar} from '@/modules/auth/account-avatar'
import {useLinkToDialog} from '@/utils/dialog'
import {tw} from '@/utils/tw'

// Whose photos a view is showing, as their faces at the start of the line
// that names the view (see ViewLine): the one place that says what is on
// screen and how much of it, so the count beside the faces is the answer to
// whatever is chosen from them.
//
//   Over the library as a whole   the account and everyone sharing with it;
//                                 opens Everyone / Only mine. While only
//                                 one's own are shown it says so in words,
//                                 since a filter left on must not pass for
//                                 photos gone missing. The Library's own
//                                 page is not named beside them: the faces
//                                 are its library. Not there until someone
//                                 shares something with the account, so
//                                 with one account Photos is as it was.
//   On an album of one's own      whoever it is shared with; opens the share
//                                 sheet, as its Share in the bar does.
//   On an album someone shares    who is in it; opens their names and Leave album.
//
// The bar itself is left as it was: nothing of sharing takes room from the
// page's own controls there but an album's Share (see SharePill).
export function useViewPeople() {
	const {albumId, sourceId, personId} = useParams()
	const {isTimeline, isMap, inHidden} = useBarRoute()
	const me = useMe()
	const {data: albums} = useAlbums({enabled: Boolean(albumId)})
	const sharers = useSharers()
	if (me === undefined) return undefined
	if (albumId) {
		const album = albums?.find((album) => album.id === albumId)
		if (!album) return undefined
		if (album.ownerId !== me) return {kind: 'shared', album, me} as const
		return album.sharedWith.length > 0 ? ({kind: 'own', album} as const) : undefined
	}
	// A source is one account's photos already, a person is shown by every
	// photo they are in, and Deleted is only ever one's own. Hidden is what
	// the account itself put away, whoever's it is, and is always all of it.
	if (sourceId || personId || inHidden) return undefined
	return (isTimeline || isMap) && sharers.length > 0 ? ({kind: 'library', me, sharers} as const) : undefined
}

export function ViewPeople() {
	const people = useViewPeople()
	if (!people) return null
	if (people.kind === 'library') return <LibraryPeople me={people.me} sharers={people.sharers} />
	if (people.kind === 'shared') return <SharedAlbumPeople album={people.album} me={people.me} />
	return <OwnAlbumPeople album={people.album} />
}

// A control in a line of small type: drawn no taller than the line, so the
// title over it stays where it is as the faces come and go, and answering
// to a finger across the 44px around it. Nothing is drawn around it, held
// or focused: the title sits close over the line. Its chevron lights instead.
const triggerClass = tw`group/people relative flex shrink-0 items-center gap-1 rounded-full outline-none transition-opacity duration-200 before:absolute before:-inset-x-2.5 before:-inset-y-4 focus:outline-none focus-visible:outline-none active:opacity-70`
const chevronClass = tw`size-3 shrink-0 opacity-50 transition-opacity duration-200 group-hover/people:opacity-100 group-focus-visible/people:opacity-100 group-data-[state=open]/people:opacity-100`
const FACE = 16

// The view's name and the words that say it is only one's own take each
// other's place in the line (see ViewLine). The one leaving has faded before
// it has closed up and the one arriving shows once there is room for it, so
// the two are never read at once and neither is cut short on its way. `gap`
// is the gap of the row it stands in, which goes with it.
export function swapMotion(gap: number, reduceMotion: boolean) {
	const room = reduceMotion ? {duration: 0} : ({type: 'spring', duration: 0.4, bounce: 0} as const)
	const gone = {width: 0, marginInlineStart: -gap, opacity: 0}
	return {
		initial: gone,
		animate: {
			width: 'auto',
			marginInlineStart: 0,
			opacity: 1,
			transition: {...room, opacity: reduceMotion ? {duration: 0} : {duration: 0.2, delay: 0.12}},
		},
		exit: {...gone, transition: {...room, opacity: {duration: reduceMotion ? 0 : 0.1}}},
	}
}

// A menu chosen from with a pointer does not hand focus back to what opened
// it: the browser takes focus given that way as the keyboard's, and the
// faces stayed lit as if something were still held. Opened from the
// keyboard, focus goes back where it was, as it should.
function usePointerOpened() {
	const byPointer = useRef(false)
	return {
		trigger: {
			onPointerDown: () => void (byPointer.current = true),
			onKeyDown: () => void (byPointer.current = false),
		},
		content: {
			onCloseAutoFocus: (event: Event) => {
				if (byPointer.current) event.preventDefault()
			},
		},
	}
}

function LibraryPeople({me, sharers}: {me: string; sharers: readonly string[]}) {
	const {t, i18n} = useTranslation()
	const [onlyMine, setOnlyMine] = useOnlyMine()
	const names = useAccountNames()
	const reduceMotion = useReducedMotion() ?? false
	const opened = usePointerOpened()
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type='button'
					className={triggerClass}
					aria-label={`${t('photos-sharing.showing')}, ${
						onlyMine ? t('photos-sharing.only-mine') : t('photos-sharing.everyone')
					}`}
					{...opened.trigger}
				>
					{/* Whose photos are on screen: one's own, with or without the others' */}
					<AvatarStack userIds={onlyMine ? [me] : [me, ...sharers]} size={FACE} />
					<ChevronDown aria-hidden className={chevronClass} />
					{/* … and in words while it is only one's own */}
					<AnimatePresence initial={false}>
						{onlyMine && (
							<motion.span
								key='only-mine'
								className='overflow-x-clip whitespace-nowrap text-white/80'
								{...swapMotion(4, reduceMotion)}
							>
								<span className='ps-0.5'>{t('photos-sharing.only-mine')}</span>
							</motion.span>
						)}
					</AnimatePresence>
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent
				align='start'
				className='min-w-52'
				aria-label={t('photos-sharing.showing')}
				{...opened.content}
			>
				<DropdownMenuPrimitive.RadioGroup
					value={onlyMine ? 'mine' : 'everyone'}
					onValueChange={(picked) => setOnlyMine(picked === 'mine')}
				>
					<DropdownMenuPrimitive.RadioItem value='everyone' className={dropdownClasses.checkboxItem.root}>
						<span className='flex min-w-0 flex-col'>
							<span>{t('photos-sharing.everyone')}</span>
							<span className='truncate text-12 text-white/40'>
								{names(sharers, i18n.language, t('photos-sharing.you'))}
							</span>
						</span>
						<DropdownMenuPrimitive.ItemIndicator className={dropdownClasses.checkboxItem.indicatorWrapper}>
							<Check className='h-4 w-4' />
						</DropdownMenuPrimitive.ItemIndicator>
					</DropdownMenuPrimitive.RadioItem>
					<DropdownMenuPrimitive.RadioItem value='mine' className={dropdownClasses.checkboxItem.root}>
						{t('photos-sharing.only-mine')}
						<DropdownMenuPrimitive.ItemIndicator className={dropdownClasses.checkboxItem.indicatorWrapper}>
							<Check className='h-4 w-4' />
						</DropdownMenuPrimitive.ItemIndicator>
					</DropdownMenuPrimitive.RadioItem>
				</DropdownMenuPrimitive.RadioGroup>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}

function OwnAlbumPeople({album}: {album: Album}) {
	const {t, i18n} = useTranslation()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	const names = useAccountNames()
	return (
		<button
			type='button'
			className={cn(triggerClass, 'hover:opacity-80')}
			aria-label={t('photos-sharing.shared-with', {names: names(album.sharedWith, i18n.language)})}
			onClick={() => navigate(linkToDialog('photos-share-album', {id: album.id}))}
		>
			<AvatarStack userIds={album.sharedWith} size={FACE} />
		</button>
	)
}

function SharedAlbumPeople({album, me}: {album: Album; me: string}) {
	const {t} = useTranslation()
	const {account} = useAccounts()
	const leave = useLeaveAlbum()
	const others = albumOthers(album, me)
	const opened = usePointerOpened()
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<button
					type='button'
					className={triggerClass}
					aria-label={t('photos-sharing.shared-by', {name: account(album.ownerId).name})}
					{...opened.trigger}
				>
					<AvatarStack userIds={others} size={FACE} />
					<ChevronDown aria-hidden className={chevronClass} />
				</button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start' className='min-w-52' {...opened.content}>
				<DropdownMenuLabel className='text-12 font-normal text-white/40'>
					{t('photos-sharing.shared-by', {name: account(album.ownerId).name})}
				</DropdownMenuLabel>
				{/* Who is in it: its owner first, then everyone else it is shared with */}
				{others.map((userId) => {
					const {name, avatarUrl} = account(userId)
					return (
						<div key={userId} className='flex items-center gap-2 px-2 py-1.5 text-13'>
							<AccountAvatar name={name} userId={userId} avatarUrl={avatarUrl} size={20} className='!shadow-none' />
							<span className='min-w-0 flex-1 truncate'>{name}</span>
						</div>
					)
				})}
				<DropdownMenuSeparator />
				<DropdownMenuItem className={contextMenuClasses.item.rootDestructive} onSelect={() => leave(album)}>
					{t('photos-sharing.leave-album')}
				</DropdownMenuItem>
			</DropdownMenuContent>
		</DropdownMenu>
	)
}
