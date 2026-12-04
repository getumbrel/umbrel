import {useParams} from 'react-router-dom'

import {useBarRoute} from '@/features/photos/components/actions-bar/use-bar-route'
import {useViewSummary} from '@/features/photos/components/actions-bar/view-line'
import {useListingScreen} from '@/features/photos/components/listing/use-listing'
import {usePhotosView} from '@/features/photos/components/view-context'
import {useLibraryStatus} from '@/features/photos/hooks/use-library'

// Whether a grid's page has nothing on it, for the bar above it to step back:
// with nothing under it there is nothing to group by date, size or select,
// and the empty screen carries the one thing worth doing there itself (its
// own Upload, an album's Add items), or says where to go (a heart on a photo).
//
// - `bare`: nothing to show. So is a view that is still being read when the
//   sidebar's count for it is already zero, so the bar does not offer its
//   controls for the beat it takes the list to come back empty.
// - `emptyScreen`: the empty screen is up (see Listing), or about to be, with
//   its actions. Not while the library is still being filled: an empty view
//   shows a spinner then, with nothing to press, and the bar keeps its Upload.
// - `title`: the view's name, which stands where the date would. A date is
//   the grid's to give, and with no grid the bar had no title at all. (A
//   person's page is named in the line under it, by a name that can be edited.)
export function useViewEmpty() {
	const {hasGrid} = useBarRoute()
	const {personId} = useParams()
	const {search} = usePhotosView()
	const screen = useListingScreen({enabled: hasGrid})
	const filling = useLibraryStatus().data?.phase === 'enriching'
	const {name, count} = useViewSummary()
	const bare = hasGrid && (screen === 'empty' || (screen === 'loading' && !search.active && count === 0))
	const emptyScreen = hasGrid && (screen === 'empty' || (bare && !filling))
	return {bare, emptyScreen, title: bare && !personId && name ? name : undefined}
}
