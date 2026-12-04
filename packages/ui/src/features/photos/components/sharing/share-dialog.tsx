import {useTranslation} from 'react-i18next'

import {Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle} from '@/components/ui/dialog'
import {ItemThumbnail} from '@/features/photos/components/listing/item-thumbnail'
import {SourceIcon} from '@/features/photos/components/sources/source-icon'
import {useAlbums, type Album} from '@/features/photos/hooks/use-library'
import {usePhotoSources} from '@/features/photos/hooks/use-photo-sources'
import {useAsked, useLibraryShares, useMe, useSharingActions} from '@/features/photos/hooks/use-sharing'
import {useQueryParams} from '@/hooks/use-query-params'
import {MemberSharePicker} from '@/modules/user-sharing'
import {trpcReact} from '@/trpc/trpc'
import {useDialogOpenProps} from '@/utils/dialog'
import {formatNumberI18n} from '@/utils/number'

// The share sheets: the one folders are shared from in Files, for an album
// (?dialog=photos-share-album, the album in ?photos-share-album-id) and for
// the whole library (?dialog=photos-share-library). Every switch applies at
// once. Any account can share its own, with any other: for a member the list
// is the owner and the other members.

export function ShareAlbumDialog() {
	const {t} = useTranslation()
	const dialogProps = useDialogOpenProps('photos-share-album')
	const {params} = useQueryParams()
	const id = params.get('photos-share-album-id')
	const me = useMe()
	const {data: albums} = useAlbums()
	// Only its owner says who an album is shared with
	const album = albums?.find((album) => album.id === id && album.ownerId === me)

	return (
		<Dialog {...dialogProps}>
			<DialogContent className='flex flex-col gap-5'>
				<DialogHeader>
					<div className='flex items-center gap-3'>
						{/* The album's cover, where a folder's sheet has its icon */}
						<span className='relative size-11 shrink-0 overflow-hidden rounded-10 bg-white/10'>
							{album?.coverId && <ItemThumbnail item={{id: album.coverId}} className='absolute inset-0' />}
						</span>
						<div className='min-w-0 flex-1'>
							<DialogTitle className='truncate'>
								{t('photos-sharing.album-title', {album: album?.name ?? ''})}
							</DialogTitle>
							<DialogDescription>{t('photos-sharing.album-description')}</DialogDescription>
						</div>
					</div>
				</DialogHeader>
				{/* The sheet stays mounted and shows whichever album the URL names.
				    Each album has switches of its own, so what is still being saved
				    for one is neither shown on the next one opened nor added to by it. */}
				<AlbumSwitches key={id} album={album} />
			</DialogContent>
		</Dialog>
	)
}

function AlbumSwitches({album}: {album: Album | undefined}) {
	const {t} = useTranslation()
	const {shareAlbum, unshareAlbum, setAlbumEveryone} = useSharingActions()
	const [sharedWith, change] = useAsked(
		album && (album.sharedWithEveryone ? 'all' : album.sharedWith),
		async (next, from) => {
			if (!album) return
			if (next === 'all') return void (await setAlbumEveryone({id: album.id, everyone: true}))
			// Turned off, everyone it is shared with stays until they are taken
			// out one by one: the list the picker hands back is who they are
			if (from === 'all') return void (await setAlbumEveryone({id: album.id, everyone: false}))
			for (const accountId of next) {
				if (!from.includes(accountId)) await shareAlbum({id: album.id, accountId})
			}
			for (const accountId of from) {
				if (!next.includes(accountId)) await unshareAlbum({id: album.id, accountId})
			}
		},
	)

	return (
		<MemberSharePicker
			accounts='others'
			sharedWith={sharedWith}
			isBusy={!album}
			onChange={change}
			everyoneDescription={t('photos-sharing.everyone-description')}
			specificLabel={t('photos-sharing.specific-users')}
			emptyLabel={t('photos-sharing.no-one-to-share-with')}
			roomy
		/>
	)
}

export function ShareLibraryDialog() {
	const {t, i18n} = useTranslation()
	const dialogProps = useDialogOpenProps('photos-share-library')
	// What is the account's own: what others share with it is not passed on
	const count = trpcReact.photos.library.summary.useQuery({mine: true}, {enabled: dialogProps.open}).data?.counts.items
	const {sharedWith, change} = useLibraryShares({enabled: dialogProps.open})
	// The library as it is seen among the sources: by its owner's face where
	// others' stand beside it (see usePhotoSources)
	const own = usePhotoSources().sources.find((source) => source.type === 'umbrel')

	return (
		<Dialog {...dialogProps}>
			<DialogContent className='flex flex-col gap-5'>
				<DialogHeader>
					<div className='flex items-center gap-3'>
						<SourceIcon type='umbrel' accountId={own?.accountId} size={44} />
						<div className='min-w-0 flex-1'>
							<DialogTitle className='truncate'>{t('photos-sharing.library-title')}</DialogTitle>
							<DialogDescription>
								{count === undefined
									? t('photos-sharing.library-description')
									: t('photos-sharing.library-description-count', {
											count,
											formattedCount: formatNumberI18n({n: count, showDecimals: false, locale: i18n.language}),
										})}
							</DialogDescription>
						</div>
					</div>
				</DialogHeader>
				<MemberSharePicker
					accounts='others'
					everyone={false}
					sharedWith={sharedWith}
					isBusy={!sharedWith}
					onChange={change}
					emptyLabel={t('photos-sharing.no-one-to-share-with')}
					roomy
				/>
			</DialogContent>
		</Dialog>
	)
}
