import {useTranslation} from 'react-i18next'
import {useLocation, useNavigate} from 'react-router-dom'

import {toast} from '@/components/ui/toast'
import {BASE_ROUTE_PATH, sectionPath, sourcePath} from '@/features/photos/constants'
import type {Album} from '@/features/photos/hooks/use-library'
import {useAccounts, useSharingActions} from '@/features/photos/hooks/use-sharing'
import {useConfirmation} from '@/providers/confirmation/use-confirmation'

// Leaving what someone else shares, which asks first: it is theirs to share
// again, not one's own to take back.

// An album: gone from one's albums, with whatever one had added to it
export function useLeaveAlbum() {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const {pathname} = useLocation()
	const confirm = useConfirmation()
	const {account} = useAccounts()
	const {leaveAlbum} = useSharingActions()
	return async (album: Pick<Album, 'id' | 'name' | 'ownerId'>) => {
		const result = await confirm({
			title: t('photos-sharing.leave-album-title', {album: album.name}),
			message: t('photos-sharing.leave-album-message', {name: account(album.ownerId).name}),
			actions: [
				{label: t('photos-sharing.leave-album'), value: 'leave', variant: 'destructive'},
				{label: t('cancel'), value: 'cancel', variant: 'default'},
			],
		}).catch(() => undefined)
		if (result?.actionValue !== 'leave') return
		try {
			await leaveAlbum({id: album.id})
			// The album's own page has nothing left to show
			if (pathname.startsWith(`${BASE_ROUTE_PATH}/albums/${album.id}`)) navigate(sectionPath('albums'))
		} catch {
			toast.error(t('photos-sharing.failed'), {area: 'photos'})
		}
	}
}

// A library: everything its owner shares that way is gone from one's own
export function useLeaveLibrary() {
	const {t} = useTranslation()
	const navigate = useNavigate()
	const {pathname} = useLocation()
	const confirm = useConfirmation()
	const {account} = useAccounts()
	const {leaveLibrary} = useSharingActions()
	return async (ownerId: string, sourceId: string) => {
		const {name} = account(ownerId)
		const result = await confirm({
			title: t('photos-sharing.leave-library-title', {name}),
			message: t('photos-sharing.leave-library-message', {name}),
			actions: [
				{label: t('photos-sharing.leave-library'), value: 'leave', variant: 'destructive'},
				{label: t('cancel'), value: 'cancel', variant: 'default'},
			],
		}).catch(() => undefined)
		if (result?.actionValue !== 'leave') return
		try {
			await leaveLibrary({ownerId})
			if (pathname === sourcePath(sourceId)) navigate(sectionPath('sources'))
		} catch {
			toast.error(t('photos-sharing.failed'), {area: 'photos'})
		}
	}
}
