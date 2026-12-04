import {useTranslation} from 'react-i18next'

import {toast} from '@/components/ui/toast'
import {useItemCache} from '@/features/photos/hooks/use-items'
import {useSharingActions} from '@/features/photos/hooks/use-sharing'
import {formatNumberI18n} from '@/utils/number'

// What is said when something is done to photos that someone else shares:
// they can be looked at, downloaded, favourited, put in albums and copied,
// and only their owner deletes them.

// "Save to my library": a copy of one's own, which stays whatever its owner
// does with theirs
export function useSaveToLibrary() {
	const {t} = useTranslation()
	const {saveToLibrary, isSaving} = useSharingActions()
	const {patch} = useItemCache()
	const save = (id: string) =>
		saveToLibrary({id}).then(
			() => {
				// It is the account's own from here on, in every list that holds
				// it: its to delete, with nothing left to save. That is how the
				// save shows, and nothing is said of it
				patch([id], (item) => ({...item, sharedBy: undefined}))
			},
			() => toast.error(t('photos-sharing.save-failed'), {area: 'photos'}),
		)
	return {save, isSaving}
}

// A delete that left shared photos where they were says how many
export function useKeptNotice() {
	const {t, i18n} = useTranslation()
	return (kept: number) => {
		if (kept === 0) return
		const formattedCount = formatNumberI18n({n: kept, showDecimals: false, locale: i18n.language})
		toast.info(t('photos-sharing.not-deleted-shared', {count: kept, formattedCount}), {area: 'photos'})
	}
}

// Taking photos out of an album someone else shares, where only the ones
// this account added are its to take out: says how many stayed
export function useNotRemovedNotice() {
	const {t, i18n} = useTranslation()
	return (stayed: number) => {
		if (stayed <= 0) return
		const formattedCount = formatNumberI18n({n: stayed, showDecimals: false, locale: i18n.language})
		toast.info(t('photos-sharing.not-removed', {count: stayed, formattedCount}), {area: 'photos'})
	}
}
