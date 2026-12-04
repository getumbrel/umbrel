import {UserPlus} from 'lucide-react'
import {useTranslation} from 'react-i18next'
import {useNavigate, useParams} from 'react-router-dom'

import {PillButton} from '@/components/ui/edge-controls'
import {useAlbums, type Album} from '@/features/photos/hooks/use-library'
import {useHasOthers, useMe} from '@/features/photos/hooks/use-sharing'
import {cn} from '@/lib/utils'
import {useLinkToDialog} from '@/utils/dialog'

// The one control sharing adds to the bar: Share, on an album of one's own,
// left of its Add (on a phone, in the date's row). It opens the share sheet
// and says the same thing whether or not the album is shared yet, so it is
// one width for the bar to make room for (see ActionsBar). Who an album is
// shared with, and whose photos any other view shows, is said by the line
// under the title (see ViewPeople). Not there with nobody to share with, so
// with one account Photos is as it was.
export function useSharePill() {
	const {albumId} = useParams()
	const me = useMe()
	const {data: albums} = useAlbums({enabled: Boolean(albumId)})
	const hasOthers = useHasOthers()
	if (!albumId || me === undefined) return undefined
	const album = albums?.find((album) => album.id === albumId)
	if (!album || album.ownerId !== me) return undefined
	return hasOthers || album.sharedWith.length > 0 ? album : undefined
}

export function SharePill({album, className}: {album: Album | undefined; className?: string}) {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const linkToDialog = useLinkToDialog()
	if (!album) return null
	return (
		<PillButton
			icon={UserPlus}
			aria-label={t('photos-sharing.share')}
			// A phone's date row has the date to keep whole: the icon alone there
			className={cn('max-md:w-11 max-md:px-0', className)}
			onClick={() => navigate(linkToDialog('photos-share-album', {id: album.id}))}
		>
			<span className='max-md:hidden'>{t('photos-sharing.share')}</span>
		</PillButton>
	)
}
