import type {MapBounds, SearchFilter} from '@/features/photos/components/view-context'
import {isFilterSection, SECTION_FILTERS} from '@/features/photos/constants'
import type {ItemFilter} from '@/features/photos/hooks/use-items'

export type RouteParameters = {
	section?: string
	sourceId?: string
	albumId?: string
	personId?: string
}

// `onlyMine`: the library is being looked at without what others share with
// it (see useOnlyMine). It narrows every view of the library as a whole, and
// not an album, which is what was put in it whoever by, nor a source, which
// is whose photos they are already, nor a person, who is counted and shown
// on People by every photo they are in, nor Hidden, which is what the account
// itself put away and is always all of it. The same whether the route names
// the album or source or a search does.
export function composeRouteFilter(
	{section, sourceId, albumId, personId}: RouteParameters,
	searchFilter: SearchFilter,
	mapBounds?: MapBounds,
	onlyMine = false,
): ItemFilter {
	const whole =
		!albumId &&
		!sourceId &&
		!personId &&
		section !== 'hidden' &&
		!searchFilter.albumIds?.length &&
		!searchFilter.sourceIds?.length
	const fixed: ItemFilter = {
		...(onlyMine && whole ? {mine: true} : {}),
		...(isFilterSection(section) ? SECTION_FILTERS[section] : {}),
		...(sourceId ? {sourceIds: [sourceId]} : {}),
		...(albumId ? {albumIds: [albumId]} : {}),
		...(personId ? {personIds: [personId]} : {}),
		// The map's list is the photos in the stretch of map on screen
		...(mapBounds ? {bounds: mapBounds} : {}),
	}
	// Search may add orthogonal constraints, but the route remains authoritative
	// for any dimension it fixes. This also prevents stale or undefined search
	// fields from broadening a section, source, album or person while navigation settles.
	return {...searchFilter, ...fixed}
}

// Whether a filter narrows nothing at all — the whole-library listing, the
// one the library calendar describes. By value, never by key count: a search
// contributes every one of its fields as undefined, so even the bare library
// route's filter carries keys. (Only mine is still the whole library, as far
// as its owner has chosen to see it: its calendar is asked for the same way.)
export function isWholeLibrary(filter: ItemFilter) {
	return (
		!filter.query &&
		filter.kind === undefined &&
		filter.subKind === undefined &&
		filter.favorite === undefined &&
		!filter.deleted &&
		!filter.hidden &&
		!filter.sourceIds?.length &&
		!filter.albumIds?.length &&
		!filter.personIds?.length &&
		!filter.dates?.length &&
		!filter.bounds
	)
}
