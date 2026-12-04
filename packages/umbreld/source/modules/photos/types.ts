import nodePath from 'node:path'

export const PHOTO_KINDS = ['photo', 'video'] as const
export const PHOTO_SUB_KINDS = ['live', 'panorama', 'screenshot', 'spherical'] as const
// Android phones are stored as 'iphone' sources and shown as 'android'; see photoSourceTypeSql.
// An 'account' is another account on this Umbrel that shares photos with this one.
export const PHOTO_SOURCE_TYPES = ['umbrel', 'iphone', 'android', 'account'] as const
export const PHOTO_SCOPE_MODES = ['everything', 'everything-except', 'only'] as const

export type PhotoKind = (typeof PHOTO_KINDS)[number]
export type PhotoSubKind = (typeof PHOTO_SUB_KINDS)[number]
export type PhotoSourceType = (typeof PHOTO_SOURCE_TYPES)[number]
export type PhotoScopeMode = (typeof PHOTO_SCOPE_MODES)[number]

export const PHOTO_EXTENSIONS = new Set([
	'.jpg',
	'.jpeg',
	'.jfif',
	'.jpe',
	'.png',
	'.gif',
	'.webp',
	'.avif',
	'.heic',
	'.heif',
	'.tif',
	'.tiff',
	'.bmp',
	'.dng',
	'.cr2',
	'.cr3',
	'.nef',
	'.arw',
	'.raf',
	'.orf',
	'.rw2',
])
export const VIDEO_EXTENSIONS = new Set([
	'.mp4',
	'.mov',
	'.m4v',
	'.mkv',
	'.webm',
	'.avi',
	'.3gp',
	'.3g2',
	'.mts',
	'.m2ts',
	'.mpg',
	'.mpeg',
	'.wmv',
	'.360',
	'.insv',
])

// macOS writes an AppleDouble `._<name>` sidecar next to a file when it copies
// it to a volume that can't store extended attributes (FAT32/exFAT, SMB/NFS
// shares, archives). It keeps the original's extension but only ever holds
// Finder info, xattrs and the resource fork, never media.
export function isAppleDouble(name: string) {
	return nodePath.basename(name).startsWith('._')
}

export function photoKind(name: string): PhotoKind | undefined {
	if (isAppleDouble(name)) return
	const extension = nodePath.extname(name).toLowerCase()
	if (PHOTO_EXTENSIONS.has(extension)) return 'photo'
	if (VIDEO_EXTENSIONS.has(extension)) return 'video'
}

export function supportsPhotos(name: string) {
	return photoKind(name) !== undefined
}

export type PhotoFilter = {
	query?: string
	kind?: PhotoKind
	subKind?: PhotoSubKind
	favorite?: boolean
	deleted?: boolean
	// Absent or false: hidden items are left out. True: only hidden items.
	// Hidden is a state of an item in the library: what is in Trash is never
	// hidden, so Deleted lists everything deleted either way.
	hidden?: boolean
	// Only the account's own, without what others share with it
	mine?: boolean
	sourceIds?: string[]
	albumIds?: string[]
	// Items showing every one of these people, together
	personIds?: string[]
	dates?: Array<{from: number; to: number}>
	bounds?: PhotoBounds
	// Items taken in any of these places, as Search names them (see
	// ../files/places.ts). Only Search narrows a view this way.
	placeIds?: string[]
}

// A stretch of the map, in degrees. West is east of east when the stretch
// crosses the antimeridian (Fiji, say), the way map libraries report it.
export type PhotoBounds = {west: number; south: number; east: number; north: number}

// The map's wire format (GET /api/photos/map/points), little-endian: how many
// of the selected items have no location (uint32), then a record per located
// item, in the timeline's order — the content hash (32 bytes: the item id as
// bytes), latitude and longitude (float32: a metre or so), takenAt (float64
// ms), flags (uint8, see MAP_POINT_FLAGS) and the tint (RGB, when flags says
// there is one)
export const MAP_POINTS_HEADER_BYTES = 4
export const MAP_POINT_BYTES = 52
export const MAP_POINT_FLAGS = {
	favorite: 1,
	video: 2,
	live: 4,
	panorama: 8,
	screenshot: 16,
	spherical: 32,
	tint: 64,
} as const

export type PhotoItem = {
	id: string
	kind: PhotoKind
	subKind?: PhotoSubKind
	takenAt: number
	takenAtOffsetMinutes?: number
	width: number
	height: number
	durationMs?: number
	isFavorite: boolean
	tint?: number
	// The account that shares it with this one, where it is not this account's own
	sharedBy?: string
}

export type PhotoItemDetail = PhotoItem & {
	fileName: string
	sizeBytes: number
	// `accountId` is who shares it, for an item that is not this account's own
	source: {id: string; name: string; type: PhotoSourceType; accountId?: string}
	// Where it is in Files. An item someone else shares is no file of this account's.
	path?: string
	createdAt: number
	importedAt: number
	exif?: {
		make?: string
		model?: string
		lens?: string
		focalLength?: string
		aperture?: string
		exposure?: string
		iso?: number
		userComment?: string
	}
	location?: {lat: number; lng: number; altitude?: number}
	albums: Array<{id: string; name: string}>
	// Who is in the picture, each with where their face is so the viewer can
	// point at it
	people: Array<{id: string; name?: string; face: PhotoFaceBox}>
}

// A face's rectangle as fractions of the picture's displayed (orientation
// applied) width and height, origin top left
export type PhotoFaceBox = {x: number; y: number; width: number; height: number}

// Someone Photos has recognised across the library. Unnamed until the user
// says who it is.
export type PhotoPerson = {
	id: string
	name?: string
	// Items this person appears in
	count: number
	// The face that stands for them: an item id and where the face is in it,
	// with the item's shape and tint (as PhotoItem carries them) so the face
	// can be framed before any of the picture has loaded
	cover: PhotoPersonFace
	isHidden: boolean
	takenFrom?: number
	takenTo?: number
}

export type PhotoPersonFace = {itemId: string; face: PhotoFaceBox; width: number; height: number; tint?: number}

// "Is this also Anna?": someone unnamed who looks like someone named seen
// again, as People lists them, with a few of their clearest faces
export type PhotoPersonSuggestion = {
	person: {id: string; name: string}
	candidate: PhotoPerson & {faces: PhotoPersonFace[]}
}

export type PhotoAlbum = {
	id: string
	name: string
	count: number
	coverId?: string
	takenFrom?: number
	takenTo?: number
	createdAt: number
	// Whose album it is, and the accounts it is shared with. Everyone in it
	// can add to it; only its owner chooses who is in it.
	ownerId: string
	sharedWith: string[]
	// Shared with every account, including the ones added later
	sharedWithEveryone: boolean
	// When it was shared with this account, where it is someone else's
	joinedAt?: number
}

export type PhotoSource = {
	id: string
	type: PhotoSourceType
	name: string
	lastImportAt?: number
	createdAt: number
	stats: {photos: number; videos: number; sizeBytes: number}
	scope?: {mode: PhotoScopeMode; paths: string[]}
	// For an 'account': who it is, and whether they share their whole library
	// (or only what is in albums). What they share takes up none of this
	// account's space, so its size is not counted.
	accountId?: string
	sharesLibrary?: boolean
}

// A change to who shares what with whom (see PhotosRepository.changeSharing)
export type PhotoSharingChange =
	| {type: 'shareAlbum'; albumId: string; accountId: string}
	| {type: 'unshareAlbum'; albumId: string; accountId: string}
	// `accountIds` is every account there is
	| {type: 'setAlbumEveryone'; albumId: string; everyone: boolean; accountIds: string[]}
	| {type: 'leaveAlbum'; albumId: string}
	| {type: 'shareLibrary'; accountId: string}
	| {type: 'unshareLibrary'; accountId: string}
	| {type: 'leaveLibrary'; ownerId: string}

// Who an account shares its library with, and who shares theirs with it
export type PhotoLibrarySharing = {sharedWith: string[]; sharedBy: string[]}

export type PhotoIndexingState =
	| {phase: 'indexing'}
	| {phase: 'enriching'; completed: number; total: number; percentage: number}
	| {phase: 'ready'; completed: number; total: number; percentage: 100}
	| {phase: 'degraded'; completed?: number; total?: number; percentage?: number; error?: string}

export type PhotoIndexingProgress = {accountId: string; state: PhotoIndexingState}

// PhotoKit's iCloud identifier names an asset, not its bytes. The role names the
// asset's component (for example a Live Photo's still or motion), so one asset
// can back several receipts.
export type PhotoBackupCloudIdentity = {cloudIdentifier: string; role: string}

// A currently indexed Home location of a receipt's bytes, with the revision a
// caller must find on disk before trusting it.
export type PhotoBackupLocation = {
	path: string
	bytes: number
	revision: {device: string; inode: string; size: number; modifiedNs: string; ctimeNs: string}
}

export type PhotoSummary = {
	// `shared` is how many of the library's items others share with the account
	counts: {items: number; favorites: number; photos: number; videos: number; deleted: number; shared: number}
	// What the account's own items take up
	sizeBytes: number
	bySubKind: Record<PhotoSubKind, number>
	bySource: Record<string, number>
	months: Array<{year: number; month: number; count: number}>
}
