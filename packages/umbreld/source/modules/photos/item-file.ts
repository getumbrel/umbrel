import nodePath from 'node:path'

import type Umbreld from '../../index.ts'
import type {Principal} from '../auth/auth.ts'
import type {ThumbnailVariant} from '../files/thumbnail-support.ts'

import type {ResolvedItem} from './repository.ts'

// Reading the file of a Photos item, for whoever has the item: over HTTP
// (see api.ts) and for an agent (see ../mcp/server.ts).
//
// Whether an account has an item is asked of Photos each time (see
// Photos.resolveItem), so what is no longer shared with it is no longer
// read. Its own is then read as its own. One that someone else shares
// (`item.owner`) is read as theirs, where they keep it, and only if it is
// still the file the index knows: whatever has been put at its path since is
// not what they shared.

// Opens the file of an item an account was just found to have
export function openPhotoItem(umbreld: Umbreld, accountId: string, item: ResolvedItem) {
	return umbreld.files.openFileForRead(
		item.path,
		item.owner?.accountId ?? accountId,
		item.owner ? {expectedRevision: item.owner.revision} : {},
	)
}

// Where the rendition of an item an account has is kept, made first if it is
// not there yet. A hidden one only for a session that has Hidden open (see
// Photos.resolveItem), and said to be (`hidden`): it is not for a browser to
// keep.
export async function photoItemThumbnail(
	umbreld: Umbreld,
	principal: Principal,
	id: string,
	variant: ThumbnailVariant,
) {
	const {accountId} = principal
	const item = await umbreld.photos.resolveItem(principal, id)
	if (!item) throw new Error('[photos-item-not-found]')
	const {hidden} = item
	const {thumbnails} = umbreld.files
	// An item's id is its content hash, which also names its renditions. One
	// that exists is served without looking at the file, so thumbnails stay
	// fast while the index is busy, and keep working while Photos still
	// lists a moved file at the path it had before the index caught up.
	const existing = await thumbnails.existingContentThumbnail(id, variant)
	if (existing) return {systemPath: existing, hidden}
	const owner = item.owner?.accountId ?? accountId
	const thumbnailUrl = await thumbnails.getThumbnailOnDemand(item.path, owner, variant)
	// Of what someone else shares, only the rendition of the content that is
	// shared is ever given: one of a file put where it was since is not
	if (item.owner) {
		const made = await thumbnails.existingContentThumbnail(id, variant)
		if (!made) throw new Error('[thumbnail-not-found]')
		return {systemPath: made, hidden}
	}
	const filename = nodePath.posix.basename(new URL(thumbnailUrl, 'http://localhost').pathname)
	return {systemPath: await thumbnails.resolveThumbnailRequest(filename, item.path, owner), hidden}
}
