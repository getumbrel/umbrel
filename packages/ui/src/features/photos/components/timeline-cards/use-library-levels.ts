import {useParams} from 'react-router-dom'

import {isWholeLibrary} from '@/features/photos/components/listing/route-filter'
import {useSearchPlan} from '@/features/photos/components/listing/use-listing'
import {usePhotosView} from '@/features/photos/components/view-context'

// The Library's levels, where they apply: on the Library itself, whole (no
// search narrowing it). Everywhere else in Photos a timeline is its grid, and
// Years / Months / Days are what its date headers are grouped by.
// - `here`: this is the Library's own page, searched or not
// - `applies`: this is the Library, and the bar's three words are its levels
// - `cards`: … and it is showing cards, not the grid: nothing on screen can
//   be selected, sized or scrubbed through
export function useLibraryLevels() {
	const {levels} = usePhotosView()
	const plan = useSearchPlan()
	const {section, sourceId, albumId, personId} = useParams()
	const here = !section && !sourceId && !albumId && !personId
	const applies = here && plan.mode === 'timeline' && isWholeLibrary(plan.filter)
	return {...levels, here, applies, cards: applies && levels.level !== 'days'}
}
