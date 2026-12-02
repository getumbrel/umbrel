// What is known of a year's covers, and where it is kept between visits.
//
// A year's covers are about three kilobytes. Kept in localStorage for each
// account, they let a return visit draw every card from memory: its colour
// in the first frame, its photograph from the browser's own cache
// (thumbnails are immutable for a year), and no request at all while the
// library is as it was. What is kept is ids, colours, counts and the
// countries and regions a year went to: enough to say where an account
// travelled and when, so it goes when the account signs out (by the start of
// its key: see modules/auth/logout.ts), and it is thrown away whole when its
// shape changes.

import type {MonthKey} from '@/features/photos/components/listing/time-rail/rail-scale'

import type {CoverPick, MonthPick} from './cover-score'
import type {TripPlace} from './places'

export type YearCovers = {
	// Each month's cover, for the months that have one yet
	picks: ReadonlyMap<MonthKey, MonthPick>
	// The months the year card shows, hero first
	covers: readonly MonthKey[]
	// How many of the year's items are videos, and of each month's when that is known
	videos?: number
	monthVideos?: ReadonlyMap<MonthKey, number>
	// Where the year went (empty: nowhere worth a line). Undefined while unknown.
	story?: readonly TripPlace[]
	// Where each month went (null: nowhere). A month not listed is not known yet.
	places: ReadonlyMap<MonthKey, TripPlace | null>
	// What the last whole read was made from: each month's count, and how
	// many favourites the library held. Undefined until there has been one.
	built?: {counts: ReadonlyMap<MonthKey, number>; favorites: number}
}

export const NO_COVERS: YearCovers = {picks: new Map(), covers: [], places: new Map()}

// Bumped whenever the shape below changes, or the rule that fills it does
// in a way old picks should not survive
// (2: a year is told by two places, and a third only when it is as large)
const VERSION = 2
// (Known to modules/auth/logout.ts, which forgets every key that starts so)
const KEY_PREFIX = 'photos:covers:'
const storageKey = (userId: string) => `${KEY_PREFIX}v${VERSION}:${userId}`
// More years than this and the oldest are let go: they are read again when seen
const MAX_YEARS = 60

// One runner-up is kept with a cover: enough to fill its place at once
const KEPT_RUNNERS_UP = 1

type StoredPick = [
	id: string,
	video: 0 | 1,
	takenAt: number,
	width: number,
	height: number,
	tint: number,
	favourite: 0 | 1,
	score: number,
]
type StoredPlace = [iso2: string, region?: string | null, name?: string]
type StoredYear = {
	// [month, count, videos or -1, place or 0 (nowhere) or null (unknown), ...picks]
	m: Array<[MonthKey, number, number, StoredPlace | 0 | null, ...StoredPick[]]>
	c: MonthKey[]
	v?: number
	s?: StoredPlace[]
	f: number
}
type Stored = {v: typeof VERSION; years: Record<string, StoredYear>}

const packPick = ({cover, score}: CoverPick): StoredPick => [
	cover.id,
	cover.kind === 'video' ? 1 : 0,
	cover.takenAt,
	cover.width,
	cover.height,
	cover.tint ?? -1,
	cover.isFavorite ? 1 : 0,
	score,
]
const unpackPick = ([id, video, takenAt, width, height, tint, favourite, score]: StoredPick): CoverPick => ({
	cover: {
		id,
		kind: video ? 'video' : 'photo',
		takenAt,
		width,
		height,
		...(tint >= 0 ? {tint} : {}),
		isFavorite: favourite === 1,
	},
	score,
})
const packPlace = (place: TripPlace): StoredPlace =>
	place.type === 'region' ? [place.iso2, place.region] : place.name ? [place.iso2, null, place.name] : [place.iso2]
const unpackPlace = ([iso2, region, name]: StoredPlace): TripPlace =>
	region ? {type: 'region', iso2, region} : {type: 'country', iso2, ...(name ? {name} : {})}

// Only a year that has been read whole is worth keeping
export function packYear({
	picks,
	covers,
	videos,
	monthVideos,
	story,
	places,
	built,
}: YearCovers): StoredYear | undefined {
	if (!built) return undefined
	return {
		m: [...built.counts].map(([key, count]) => {
			const pick = picks.get(key)
			const place = places.get(key)
			return [
				key,
				count,
				monthVideos?.get(key) ?? -1,
				place === undefined ? null : place === null ? 0 : packPlace(place),
				...(pick ? [pick, ...pick.more.slice(0, KEPT_RUNNERS_UP)].map(packPick) : []),
			]
		}),
		c: [...covers],
		...(videos !== undefined ? {v: videos} : {}),
		...(story ? {s: story.map(packPlace)} : {}),
		f: built.favorites,
	}
}

export function unpackYear(stored: StoredYear): YearCovers {
	const picks = new Map<MonthKey, MonthPick>()
	const places = new Map<MonthKey, TripPlace | null>()
	const counts = new Map<MonthKey, number>()
	const monthVideos = new Map<MonthKey, number>()
	for (const [key, count, videos, place, ...stack] of stored.m) {
		counts.set(key, count)
		if (videos >= 0) monthVideos.set(key, videos)
		if (place !== null) places.set(key, place === 0 ? null : unpackPlace(place))
		const [best, ...more] = stack.map(unpackPick)
		if (best) picks.set(key, {...best, more})
	}
	return {
		picks,
		covers: stored.c.filter((key) => picks.has(key)),
		videos: stored.v,
		// (every month's, or none: a year's months are known together)
		monthVideos: monthVideos.size === counts.size ? monthVideos : undefined,
		story: stored.s?.map(unpackPlace),
		places,
		built: {counts, favorites: stored.f},
	}
}

type Storage = Pick<globalThis.Storage, 'getItem' | 'setItem' | 'removeItem'>

// What was kept for an account. Anything that does not read back as what was
// written (an older shape, a cut-off write, someone's edit) is nothing at all.
export function readCovers(storage: Storage | undefined, userId: string): Map<number, YearCovers> {
	const years = new Map<number, YearCovers>()
	try {
		const stored = JSON.parse(storage?.getItem(storageKey(userId)) ?? 'null') as Stored | null
		if (stored?.v !== VERSION) return years
		for (const [year, covers] of Object.entries(stored.years)) {
			try {
				years.set(Number(year), unpackYear(covers))
			} catch {
				// This year is read again; the others are kept
			}
		}
	} catch {
		// Unreadable, or storage is not to be had: every year is read again
	}
	return years
}

export function writeCovers(storage: Storage | undefined, userId: string, years: ReadonlyMap<number, YearCovers>) {
	const stored: Stored = {v: VERSION, years: {}}
	const newest = [...years.keys()].sort((a, b) => b - a).slice(0, MAX_YEARS)
	for (const year of newest) {
		const packed = packYear(years.get(year)!)
		if (packed) stored.years[year] = packed
	}
	try {
		if (Object.keys(stored.years).length === 0) storage?.removeItem(storageKey(userId))
		else storage?.setItem(storageKey(userId), JSON.stringify(stored))
	} catch {
		// Full, or private browsing: the next visit reads the covers again
	}
}
