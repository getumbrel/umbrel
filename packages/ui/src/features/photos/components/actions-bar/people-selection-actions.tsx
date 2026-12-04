import {Check, Merge, UserRoundMinus} from 'lucide-react'
import {useTranslation} from 'react-i18next'

import {PillButton} from '@/components/ui/edge-controls'
import {toast} from '@/components/ui/toast'
import {confirmMerge} from '@/features/photos/components/people/merge-confirm'
import {failMergeFlight, startMergeFlight} from '@/features/photos/components/people/merge-flight'
import {usePhotosSelection} from '@/features/photos/components/selection-context'
import {usePeople, usePeopleActions} from '@/features/photos/hooks/use-people'
import {useBreakpoint} from '@/utils/tw'

// What the actions bar offers while people are selected on the People page:
// merge them into one — the same person recognised more than once — or hide
// them from People. A merge asks first (see confirmMerge) and shows who
// remains: the one with a name, else whoever is in the most photos; of
// several with names, whichever the user says.
//
// Hiding someone's photos is not offered here. It takes a person out of the
// library and goes on doing so, which is decided about one person, looking at
// them (see usePersonMenu), not about a handful ticked on the way past.
export function PeopleSelectionActions() {
	const {t} = useTranslation()
	const breakpoint = useBreakpoint()
	const phone = breakpoint === 'sm'
	const {ids, done} = usePhotosSelection()
	const {people} = usePeople()
	const {mergePeople, setPersonHidden} = usePeopleActions()
	const selected = people.filter((person) => ids.has(person.id))
	const failed = () => toast.error(t('photos-selection.failed'), {area: 'photos'})

	const merge = async () => {
		if (selected.length < 2) return
		const into = await confirmMerge({people: selected})
		if (!into) return
		const ids = selected.filter((person) => person.id !== into).map((person) => person.id)
		// Leaving selection gives the page back its question, which moves the
		// grid: not while faces are flying across it
		const landed = startMergeFlight({into, ids})
		Promise.all([mergePeople({into, ids}), landed])
			.then(done)
			.catch(() => {
				failMergeFlight()
				failed()
			})
	}
	const hide = () =>
		Promise.all(selected.map((person) => setPersonHidden({id: person.id, hidden: true})))
			.then(done)
			.catch(failed)

	return (
		<>
			<PillButton
				icon={Merge}
				disabled={selected.length < 2}
				onClick={merge}
				aria-label={phone ? t('photos-people.merge') : undefined}
			>
				{phone ? null : t('photos-people.merge')}
			</PillButton>
			<PillButton
				// A person's glyph, not the crossed eye: that one is Hidden's, where photos go
				icon={UserRoundMinus}
				disabled={selected.length === 0}
				onClick={hide}
				aria-label={phone ? t('photos-people.hide') : undefined}
			>
				{phone ? null : t('photos-people.hide')}
			</PillButton>
			{phone ? (
				<PillButton icon={Check} aria-label={t('done')} onClick={done} />
			) : (
				<PillButton icon={Check} onClick={done}>
					{t('done')}
				</PillButton>
			)}
		</>
	)
}
