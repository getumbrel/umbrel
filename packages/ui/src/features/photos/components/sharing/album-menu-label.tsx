import {AvatarStack} from '@/features/photos/components/sharing/avatar-stack'
import type {Album} from '@/features/photos/hooks/use-library'
import {albumOthers, useMe} from '@/features/photos/hooks/use-sharing'

// An album's name in an "Add to album" menu, with whoever else is in it: a
// photo added to a shared album is one they all see
export function AlbumMenuLabel({album}: {album: Pick<Album, 'name' | 'ownerId' | 'sharedWith'>}) {
	const me = useMe()
	const others = me === undefined ? [] : albumOthers(album, me)
	if (others.length === 0) return <>{album.name}</>
	return (
		<span className='flex min-w-0 flex-1 items-center justify-between gap-3'>
			<span className='min-w-0 truncate'>{album.name}</span>
			<AvatarStack userIds={others} size={16} />
		</span>
	)
}
