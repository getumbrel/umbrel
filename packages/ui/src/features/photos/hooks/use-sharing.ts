import {useMutation} from '@tanstack/react-query'
import {useMemo, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {toast, type ToastArea} from '@/components/ui/toast'
import type {Album} from '@/features/photos/hooks/use-library'
import {dashboardAuthHeaders} from '@/modules/auth/http-auth'
import {trpcReact} from '@/trpc/trpc'

// Sharing between accounts: who there is to share with, what is shared with
// whom, and the "Only mine" view of a library that others share into.

export {mineFilter, useOnlyMine} from '@/features/photos/hooks/only-mine'
export {useAccounts, useHasOthers, useMe, type Account} from '@/features/photos/hooks/use-accounts'

// ── Who shares what ───────────────────────────────────────────────────────

// The accounts sharing anything with this one, each of which is a source
// (see usePhotoSources): the faces under the Library's title (see ViewPeople)
export function useSharers() {
	const {data: sources} = trpcReact.photos.sources.list.useQuery()
	return useMemo(
		() =>
			(sources ?? []).flatMap((source) => (source.type === 'account' && source.accountId ? [source.accountId] : [])),
		[sources],
	)
}

// Who the account shares its own library with, and who shares theirs with it
export const useLibrarySharing = ({enabled = true} = {}) =>
	trpcReact.photos.library.sharing.useQuery(undefined, {enabled})

// Whether an album is the account's own. Until the account is known, by
// whether it was ever shared with it: only someone else's album was.
export function isOwnAlbum(album: Pick<Album, 'ownerId' | 'joinedAt'>, me: string | undefined) {
	return me === undefined ? album.joinedAt === undefined : album.ownerId === me
}

// Everyone in an album but the account looking at it: whoever it is shared
// with for its owner, and its owner with the others for anyone else
export function albumOthers(album: Pick<Album, 'ownerId' | 'sharedWith'>, me: string | undefined) {
	return [album.ownerId, ...album.sharedWith].filter((userId) => userId !== me)
}

export function useSharingActions() {
	const utils = trpcReact.useUtils()
	// Who something is shared with changes whose photos are in whose library:
	// everything of Photos' is read again, item lists when next shown
	const refresh = () => utils.photos.invalidate()
	const options = {onSettled: refresh}
	const shareAlbum = trpcReact.photos.albums.share.useMutation(options)
	const unshareAlbum = trpcReact.photos.albums.unshare.useMutation(options)
	const setAlbumEveryone = trpcReact.photos.albums.setEveryone.useMutation(options)
	const leaveAlbum = trpcReact.photos.albums.leave.useMutation(options)
	const shareLibrary = trpcReact.photos.library.share.useMutation(options)
	const unshareLibrary = trpcReact.photos.library.unshare.useMutation(options)
	const leaveLibrary = trpcReact.photos.library.leave.useMutation(options)
	// A copy of one's own of a photo someone else shares (see the Photos API's
	// /save): stored like an upload, without the bytes leaving the device
	const save = useMutation({
		mutationFn: async ({id}: {id: string}) => {
			const response = await fetch(`/api/photos/save/${encodeURIComponent(id)}`, {
				method: 'POST',
				headers: dashboardAuthHeaders(),
			})
			if (!response.ok) throw new Error(`Unable to save the photo (${response.status})`)
			return (await response.json()) as {status: 'imported' | 'duplicate'}
		},
		onSettled: refresh,
	})
	return {
		shareAlbum: shareAlbum.mutateAsync,
		unshareAlbum: unshareAlbum.mutateAsync,
		setAlbumEveryone: setAlbumEveryone.mutateAsync,
		leaveAlbum: leaveAlbum.mutateAsync,
		shareLibrary: shareLibrary.mutateAsync,
		unshareLibrary: unshareLibrary.mutateAsync,
		leaveLibrary: leaveLibrary.mutateAsync,
		saveToLibrary: save.mutateAsync,
		isSaving: save.isPending,
	}
}

// ── The switches of a share ───────────────────────────────────────────────

type SharedWith = 'all' | string[]

// A switch shows what was asked of it the moment it is thrown, and stays in
// reach: nothing dims while the change is saved. Switches thrown one after
// another are saved in turn, each from what the one before it left. When it
// is all saved the switches are back to showing what the server says, which
// by then is the same; a change that failed is taken back the same way, with
// a word to say so (from `area`: where the switches are).
export function useAsked(
	saved: SharedWith | undefined,
	save: (next: SharedWith, from: SharedWith) => Promise<void>,
	area: ToastArea = 'photos',
) {
	const {t} = useTranslation()
	const [asked, setAsked] = useState<SharedWith>()
	const run = useRef<{next?: SharedWith; running: boolean}>({running: false})
	const change = async (next: SharedWith) => {
		if (saved === undefined) return
		setAsked(next)
		run.current.next = next
		if (run.current.running) return
		run.current.running = true
		let from = saved
		try {
			while (run.current.next !== undefined) {
				const to = run.current.next
				run.current.next = undefined
				await save(to, from)
				from = to
			}
		} catch {
			run.current.next = undefined
			toast.error(t('photos-sharing.failed'), {area})
		} finally {
			run.current.running = false
			setAsked(undefined)
		}
	}
	return [asked ?? saved, change] as const
}

// Who the account shares its own library with, as switches show it: in
// Photos, and for the owner beside everything else of theirs a member is
// given (Settings > Users). There is no sharing it with everyone.
export function useLibraryShares({enabled = true, area}: {enabled?: boolean; area?: ToastArea} = {}) {
	const sharing = useLibrarySharing({enabled})
	const {shareLibrary, unshareLibrary} = useSharingActions()
	const [sharedWith, change] = useAsked(
		sharing.data?.sharedWith,
		async (next, from) => {
			if (next === 'all' || from === 'all') return
			for (const accountId of from) {
				if (!next.includes(accountId)) await unshareLibrary({accountId})
			}
			for (const accountId of next) {
				if (!from.includes(accountId)) await shareLibrary({accountId})
			}
		},
		area,
	)
	return {sharedWith: sharedWith === 'all' ? undefined : sharedWith, change, isError: sharing.isError}
}
