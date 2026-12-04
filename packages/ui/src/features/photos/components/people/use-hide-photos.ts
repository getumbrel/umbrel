import {useTranslation} from 'react-i18next'

import {toast} from '@/components/ui/toast'
import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {confirmHidePhotos} from '@/features/photos/components/people/hide-photos-confirm'
import {usePeopleActions, type Person} from '@/features/photos/hooks/use-people'

// Hiding everything someone is in, and stopping. Both ask first (see
// HidePhotosDialog) and then happen at once: the question closes and the
// person leaves where they were, which is all that says it was done (a toast
// here is for what went wrong). Each resolves to whether it was done.
export function useHidePhotos() {
	const {t} = useTranslation()
	const {lock, person: narrowedTo, setPerson} = usePhotosHidden()
	const {setPhotosHidden} = usePeopleActions()

	const set = async (person: Person, hide: boolean) => {
		if (!(await confirmHidePhotos({person, hide}))) return false
		// Hidden narrowed to someone who is leaving it is all of Hidden again
		if (!hide && narrowedTo === person.id) setPerson(undefined)
		try {
			await setPhotosHidden({ids: [person.id], hidden: hide})
			return true
		} catch (error) {
			// The server has locked Hidden since it was opened here
			if ((error as {data?: {code?: string} | null}).data?.code === 'FORBIDDEN') lock()
			else toast.error(t('photos-selection.failed'), {area: 'photos'})
			return false
		}
	}
	return {
		hidePhotos: (person: Person) => set(person, true),
		stopHidingPhotos: (person: Person) => set(person, false),
	}
}
