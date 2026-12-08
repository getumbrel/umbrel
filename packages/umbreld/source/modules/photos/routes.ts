import {TRPCError} from '@trpc/server'
import z from 'zod'

import {NativeSessionRequiredError, type Principal} from '../auth/auth.ts'
import type {Context} from '../server/trpc/context.ts'
import {privateProcedure, privateProcedureWithMembers, router} from '../server/trpc/trpc.ts'

import type {PeopleChange} from './people.ts'

import {
	isPhotoCloudIdentifier,
	PhotosHiddenLockedError,
	PHOTO_BACKUP_SOURCE_ID_PATTERN,
	PHOTO_FILE_EXTENSION_PATTERN,
	PHOTO_RESOURCE_KEY_PATTERN,
	PHOTO_RESOURCE_ROLE_PATTERN,
} from './photos.ts'
import {PHOTO_KINDS, PHOTO_SCOPE_MODES, PHOTO_SUB_KINDS} from './types.ts'

const backupSourceInput = z.object({
	sourceId: z.string().regex(PHOTO_BACKUP_SOURCE_ID_PATTERN),
	suggestedName: z
		.string()
		.trim()
		.min(1)
		.max(100)
		.regex(/^[^\u0000-\u001f\u007f]*$/),
	// This phone is taking the backup over from another, so it takes this name
	continuing: z.boolean().optional(),
})

const backupResourceReceiptsInput = z.object({
	sourceId: z.string().regex(PHOTO_BACKUP_SOURCE_ID_PATTERN),
	resources: z
		.array(
			z.object({
				resourceKey: z.string().regex(PHOTO_RESOURCE_KEY_PATTERN),
				fileExtension: z.string().regex(PHOTO_FILE_EXTENSION_PATTERN),
			}),
		)
		.max(256),
})

// The body of POST /api/photos/claim, which a backup grant authorizes
export const backupResourceClaimsInput = z.object({
	resources: z
		.array(
			z
				.object({
					resourceKey: z.string().regex(PHOTO_RESOURCE_KEY_PATTERN),
					fileExtension: z.string().regex(PHOTO_FILE_EXTENSION_PATTERN),
					// Both or neither. Without them a resource is only confirmed by its key.
					cloudIdentifier: z.string().refine(isPhotoCloudIdentifier).optional(),
					role: z.string().regex(PHOTO_RESOURCE_ROLE_PATTERN).optional(),
				})
				.refine((resource) => (resource.cloudIdentifier === undefined) === (resource.role === undefined)),
		)
		.max(256),
})

// Shared with the HTTP map endpoint (see api.ts)
export const filterSchema = z.object({
	query: z.string().optional(),
	kind: z.enum(PHOTO_KINDS).optional(),
	subKind: z.enum(PHOTO_SUB_KINDS).optional(),
	favorite: z.boolean().optional(),
	deleted: z.boolean().optional(),
	hidden: z.boolean().optional(),
	mine: z.boolean().optional(),
	sourceIds: z.array(z.string()).optional(),
	albumIds: z.array(z.string()).optional(),
	personIds: z.array(z.string()).optional(),
	dates: z.array(z.object({from: z.number(), to: z.number()})).optional(),
	bounds: z
		.object({
			west: z.number().min(-180).max(180),
			south: z.number().min(-90).max(90),
			east: z.number().min(-180).max(180),
			north: z.number().min(-90).max(90),
		})
		.optional(),
})
const ids = z.object({ids: z.array(z.string()).min(1)})
const principal = (context: {principal?: Principal}) => {
	if (!context.principal) throw new TRPCError({code: 'UNAUTHORIZED'})
	return context.principal
}
const accountId = (context: {principal?: Principal}) => principal(context).accountId
// Hidden asked for by a session that hasn't opened it, or whose unlock ran out
export const lockedOut = (error: unknown): never => {
	if (error instanceof PhotosHiddenLockedError) throw new TRPCError({code: 'FORBIDDEN', message: 'Hidden is locked'})
	throw error
}
// A change to someone, which is to someone who isn't there when it changes nothing
const changePeople = async (context: Context, change: PeopleChange) => {
	if (!(await context.umbreld.photos.changePeople(accountId(context), change))) {
		throw new TRPCError({code: 'NOT_FOUND'})
	}
}

// A change to who something is shared with, which is to nothing when it changes nothing
const changeSharing = async (
	context: Context,
	change: Parameters<Context['umbreld']['photos']['changeSharing']>[1],
) => {
	let changed
	try {
		changed = await context.umbreld.photos.changeSharing(accountId(context), change)
	} catch (error) {
		if (error instanceof Error && error.message === '[photos-account-not-found]') {
			throw new TRPCError({code: 'BAD_REQUEST', message: 'No such account to share with'})
		}
		throw error
	}
	if (!changed) throw new TRPCError({code: 'NOT_FOUND'})
}

export default router({
	createBackupGrant: privateProcedureWithMembers.input(backupSourceInput).mutation(async ({ctx, input}) => {
		if (!ctx.request || !ctx.response) {
			throw new TRPCError({code: 'METHOD_NOT_SUPPORTED', message: 'HTTP transport required'})
		}

		const client = await ctx.umbreld.auth.nativeClient(ctx.principal!).catch((error) => {
			if (error instanceof NativeSessionRequiredError) {
				throw new TRPCError({code: 'FORBIDDEN', message: error.message})
			}
			throw error
		})
		// The source records which platform the phone runs, so Photos can show it as one.
		const grant = await ctx.umbreld.photos.createBackupGrant({
			principal: ctx.principal!,
			...input,
			platform: client?.platform,
		})
		ctx.response.set('Cache-Control', 'no-store')
		return grant
	}),

	revokeBackupGrant: privateProcedureWithMembers.mutation(async ({ctx}) => {
		return ctx.umbreld.auth.revokePhotoBackupGrant(ctx.principal!).catch((error) => {
			if (error instanceof NativeSessionRequiredError) {
				throw new TRPCError({code: 'FORBIDDEN', message: error.message})
			}
			throw error
		})
	}),

	// tRPC mutations use POST, keeping a bounded batch of resource keys out of the
	// URL. This procedure is read-only and safe for native clients to replay after a
	// route change.
	confirmedBackupResources: privateProcedureWithMembers
		.input(backupResourceReceiptsInput)
		.mutation(async ({ctx, input}) => {
			return ctx.umbreld.photos.confirmedBackupResources({
				accountId: ctx.principal!.accountId,
				...input,
			})
		}),

	// A server without this procedure (2.0.0) answers 404, which is how clients
	// learn it has none of the listed capabilities.
	backupSources: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.backupSources(accountId(ctx))),

	library: router({
		// With `mine`, of the account's own alone, without what others share with it
		summary: privateProcedureWithMembers
			.input(z.object({mine: z.boolean().default(false)}).default({}))
			.query(({ctx, input}) => ctx.umbreld.photos.summary(accountId(ctx), input.mine)),
		// Who the account shares its whole library with, and who shares theirs with it
		sharing: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.librarySharing(accountId(ctx))),
		// Everything that is the account's own, less what is deleted, joins the
		// library of the one it is shared with, and nothing that was shared
		// with the account itself
		share: privateProcedureWithMembers
			.input(z.object({accountId: z.string()}))
			.mutation(({ctx, input}) => changeSharing(ctx, {type: 'shareLibrary', ...input})),
		unshare: privateProcedureWithMembers
			.input(z.object({accountId: z.string()}))
			.mutation(({ctx, input}) => changeSharing(ctx, {type: 'unshareLibrary', ...input})),
		// Gives up the library `ownerId` shares with the account, until they share it again
		leave: privateProcedureWithMembers
			.input(z.object({ownerId: z.string()}))
			.mutation(({ctx, input}) => changeSharing(ctx, {type: 'leaveLibrary', ...input})),
		// For the dialog that deletes an account: what the others lose with it.
		// Only how much of it there is, which is all its owner is told of what
		// anyone else shares.
		accountSharing: privateProcedure
			.input(z.object({userId: z.string()}))
			.query(({ctx, input}) => ctx.umbreld.photos.accountSharing(input.userId)),
		status: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.indexingState(accountId(ctx))),
	}),

	// Hidden: what the user has taken out of the library, opened for a session
	// with the account's password. Until then `items.list` and `neighbors`
	// refuse a filter with `hidden: true` (FORBIDDEN), and hidden items are
	// NOT_FOUND by id, from `items.get` to their thumbnails and originals.
	hidden: router({
		// Whether there is anything hidden, never how much
		status: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.hiddenStatus(accountId(ctx))),
		// Checks the password as user.verifyPassword does, with the same errors
		// (UNAUTHORIZED, and TOO_MANY_REQUESTS after too many wrong guesses).
		// Hidden then stays open while it is used, until `lock` or 15 minutes
		// without asking for anything in it.
		unlock: privateProcedureWithMembers.input(z.object({password: z.string()})).mutation(async ({ctx, input}) => {
			const who = principal(ctx)
			if (who.actor === 'system') throw new TRPCError({code: 'FORBIDDEN', message: 'Hidden needs a signed-in session'})
			const loginId = ctx.umbreld.auth.loginId(who)
			if (!(await ctx.user.validateAccountPassword(who.accountId, input.password, loginId))) {
				throw new TRPCError({code: 'UNAUTHORIZED', message: 'Incorrect password'})
			}
			ctx.umbreld.photos.unlockHidden(who)
			return true
		}),
		lock: privateProcedureWithMembers.mutation(({ctx}) => {
			ctx.umbreld.photos.lockHidden(principal(ctx))
			return true
		}),
		// The people in what is hidden, whether or not they are also in the library
		people: privateProcedureWithMembers.query(({ctx}) =>
			ctx.umbreld.photos.listHiddenPeople(principal(ctx)).catch(lockedOut),
		),
	}),

	items: router({
		list: privateProcedureWithMembers
			.input(
				z.object({
					filter: filterSchema.default({}),
					cursor: z.string().optional(),
					limit: z.number().int().min(1).max(1000).default(200),
				}),
			)
			.query(({ctx, input}) =>
				ctx.umbreld.photos.listItems(principal(ctx), input.filter, input.cursor, input.limit).catch(lockedOut),
			),
		get: privateProcedureWithMembers
			.input(z.object({id: z.string(), deleted: z.boolean().default(false)}))
			.query(async ({ctx, input}) => {
				const item = await ctx.umbreld.photos.getItem(principal(ctx), input.id, input.deleted)
				if (!item) throw new TRPCError({code: 'NOT_FOUND'})
				return item
			}),
		neighbors: privateProcedureWithMembers
			.input(z.object({id: z.string(), filter: filterSchema.default({})}))
			.query(async ({ctx, input}) => {
				const neighbors = await ctx.umbreld.photos.neighbors(principal(ctx), input.id, input.filter).catch(lockedOut)
				if (!neighbors) throw new TRPCError({code: 'NOT_FOUND'})
				return neighbors
			}),
		createDownload: privateProcedureWithMembers.input(ids).mutation(async ({ctx, input}) => {
			try {
				return {ticket: await ctx.umbreld.photos.createDownloadTicket(principal(ctx), input.ids)}
			} catch (error) {
				if (error instanceof Error && error.message === '[photos-item-not-found]') {
					throw new TRPCError({code: 'NOT_FOUND'})
				}
				throw error
			}
		}),
		setFavorite: privateProcedureWithMembers
			.input(ids.extend({favorite: z.boolean()}))
			.mutation(({ctx, input}) => ctx.umbreld.photos.setFavorite(accountId(ctx), input.ids, input.favorite)),
		// Hiding needs only the account; taking items out of Hidden needs it open
		setHidden: privateProcedureWithMembers
			.input(ids.extend({hidden: z.boolean()}))
			.mutation(({ctx, input}) =>
				ctx.umbreld.photos.setHidden(principal(ctx), input.ids, input.hidden).catch(lockedOut),
			),
		delete: privateProcedureWithMembers
			.input(ids)
			.mutation(({ctx, input}) => ctx.umbreld.photos.deleteItems(accountId(ctx), input.ids)),
		restore: privateProcedureWithMembers
			.input(ids)
			.mutation(({ctx, input}) => ctx.umbreld.photos.restoreItems(accountId(ctx), input.ids)),
		deletePermanently: privateProcedureWithMembers
			.input(z.object({ids: z.array(z.string()).optional()}))
			.mutation(({ctx, input}) => ctx.umbreld.photos.deletePermanently(accountId(ctx), input.ids)),
	}),

	map: router({
		basemap: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.map.status()),
	}),

	people: router({
		// Hidden people are left out unless asked for
		list: privateProcedureWithMembers
			.input(z.object({hidden: z.boolean().default(false)}).default({}))
			.query(({ctx, input}) => ctx.umbreld.photos.listPeople(accountId(ctx), input.hidden)),
		// An empty name makes the person unnamed again
		rename: privateProcedureWithMembers
			.input(z.object({id: z.string(), name: z.string().trim().max(100)}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'rename', ...input})),
		// Folds `ids` into `into`: one person afterwards, keeping `into`'s name
		merge: privateProcedureWithMembers
			.input(ids.extend({into: z.string()}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'merge', ...input})),
		// Takes apart someone two people were merged into by mistake. Which faces
		// were whose is not kept, so the person goes, with their name, and each
		// of their faces is placed again: with whoever it resembles, or in new
		// unnamed people to name and merge. Nobody else's faces move.
		unmerge: privateProcedureWithMembers
			.input(z.object({id: z.string()}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'unmerge', ...input})),
		setHidden: privateProcedureWithMembers
			.input(z.object({id: z.string(), hidden: z.boolean()}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'setHidden', ...input})),
		// Moves everything these people are in to Hidden, and keeps moving what
		// they are recognised in afterwards. Bringing it back needs Hidden open.
		setPhotosHidden: privateProcedureWithMembers
			.input(ids.extend({hidden: z.boolean()}))
			.mutation(({ctx, input}) =>
				ctx.umbreld.photos.setPeoplePhotosHidden(principal(ctx), input.ids, input.hidden).catch(lockedOut),
			),
		// How many items setPhotosHidden would move, and how many it would leave
		// in Hidden because of someone else in them
		countPhotos: privateProcedureWithMembers
			.input(ids.extend({hidden: z.boolean()}))
			.query(({ctx, input}) =>
				ctx.umbreld.photos.countPeoplePhotos(principal(ctx), input.ids, input.hidden).catch(lockedOut),
			),
		// Without an item, the cover goes back to the automatic choice
		setCover: privateProcedureWithMembers
			.input(z.object({id: z.string(), itemId: z.string().optional()}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'setCover', ...input})),
		// "This isn't them": takes the person off these items for good, so
		// recognition does not put them back
		removeItems: privateProcedureWithMembers.input(ids.extend({id: z.string()})).mutation(async ({ctx, input}) => {
			await ctx.umbreld.photos.changePeople(accountId(ctx), {type: 'removeItems', id: input.id, itemIds: input.ids})
		}),
		// "Is this also Anna?": unnamed people who look like someone named seen
		// again. Yes is a merge into them; no is dismissSuggestion.
		suggestions: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.listPersonSuggestions(accountId(ctx))),
		// "No, that isn't them": `candidateId` is never offered as `id` again
		dismissSuggestion: privateProcedureWithMembers
			.input(z.object({id: z.string(), candidateId: z.string()}))
			.mutation(({ctx, input}) => changePeople(ctx, {type: 'dismissSuggestion', ...input})),
	}),

	albums: router({
		list: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.listAlbums(accountId(ctx))),
		create: privateProcedureWithMembers
			.input(z.object({name: z.string().trim().min(1), ids: z.array(z.string()).optional()}))
			.mutation(({ctx, input}) => ctx.umbreld.photos.createAlbum(accountId(ctx), input.name, input.ids)),
		rename: privateProcedureWithMembers
			.input(z.object({id: z.string(), name: z.string().trim().min(1)}))
			.mutation(async ({ctx, input}) => {
				if (!(await ctx.umbreld.photos.renameAlbum(accountId(ctx), input.id, input.name))) {
					throw new TRPCError({code: 'NOT_FOUND'})
				}
			}),
		setCover: privateProcedureWithMembers
			.input(z.object({id: z.string(), itemId: z.string().optional()}))
			.mutation(async ({ctx, input}) => {
				if (!(await ctx.umbreld.photos.setAlbumCover(accountId(ctx), input.id, input.itemId))) {
					throw new TRPCError({code: 'NOT_FOUND'})
				}
			}),
		delete: privateProcedureWithMembers.input(z.object({id: z.string()})).mutation(async ({ctx, input}) => {
			if (!(await ctx.umbreld.photos.deleteAlbum(accountId(ctx), input.id))) {
				throw new TRPCError({code: 'NOT_FOUND'})
			}
		}),
		addItems: privateProcedureWithMembers
			.input(ids.extend({id: z.string()}))
			.mutation(({ctx, input}) => ctx.umbreld.photos.addAlbumItems(accountId(ctx), input.id, input.ids)),
		removeItems: privateProcedureWithMembers
			.input(ids.extend({id: z.string()}))
			.mutation(({ctx, input}) => ctx.umbreld.photos.removeAlbumItems(accountId(ctx), input.id, input.ids)),
		// Sharing an album, which only its owner does. Everyone it is shared
		// with sees it among their albums and what is in it in their library,
		// and can add to it.
		share: privateProcedureWithMembers
			.input(z.object({id: z.string(), accountId: z.string()}))
			.mutation(({ctx, input}) =>
				changeSharing(ctx, {type: 'shareAlbum', albumId: input.id, accountId: input.accountId}),
			),
		unshare: privateProcedureWithMembers
			.input(z.object({id: z.string(), accountId: z.string()}))
			.mutation(({ctx, input}) =>
				changeSharing(ctx, {type: 'unshareAlbum', albumId: input.id, accountId: input.accountId}),
			),
		// With every account there is, and each one made from now on. Turned
		// off, whoever it is shared with stays until they are taken out.
		setEveryone: privateProcedureWithMembers
			.input(z.object({id: z.string(), everyone: z.boolean()}))
			.mutation(({ctx, input}) =>
				changeSharing(ctx, {type: 'setAlbumEveryone', albumId: input.id, everyone: input.everyone}),
			),
		// Gives up an album someone else shares with the account, taking what
		// the account added out of it, until its owner shares it again
		leave: privateProcedureWithMembers
			.input(z.object({id: z.string()}))
			.mutation(({ctx, input}) => changeSharing(ctx, {type: 'leaveAlbum', albumId: input.id})),
	}),

	sources: router({
		list: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.photos.listSources(accountId(ctx))),
		rename: privateProcedureWithMembers
			.input(z.object({id: z.string(), name: backupSourceInput.shape.suggestedName}))
			.mutation(async ({ctx, input}) => {
				if (!(await ctx.umbreld.photos.renameSource(accountId(ctx), input.id, input.name))) {
					throw new TRPCError({code: 'NOT_FOUND'})
				}
			}),
		update: privateProcedureWithMembers
			.input(
				z.object({
					id: z.string(),
					scope: z.object({mode: z.enum(PHOTO_SCOPE_MODES), paths: z.array(z.string())}).optional(),
				}),
			)
			.mutation(async ({ctx, input}) => {
				let source
				try {
					source = await ctx.umbreld.photos.updateSource(accountId(ctx), input.id, input.scope)
				} catch (error) {
					if (error instanceof Error && error.message === '[photos-invalid-scope-path]') {
						throw new TRPCError({code: 'BAD_REQUEST', message: 'Source paths must be inside your home folder'})
					}
					if (error instanceof Error && error.message === '[photos-source-scope-unsupported]') {
						throw new TRPCError({code: 'BAD_REQUEST', message: 'This source does not support folder scope'})
					}
					throw error
				}
				if (!source) throw new TRPCError({code: 'NOT_FOUND'})
				return source
			}),
		// For the remove dialog: how many items a phone has, hidden ones included,
		// and how many of them would go to Trash
		removalItemCount: privateProcedureWithMembers.input(z.object({id: z.string()})).query(async ({ctx, input}) => {
			const count = await ctx.umbreld.photos.sourceRemovalItemCount(accountId(ctx), input.id)
			if (count === undefined) throw new TRPCError({code: 'NOT_FOUND', message: 'No such phone backup'})
			return count
		}),

		remove: privateProcedureWithMembers
			.input(z.object({id: z.string(), keepItems: z.boolean().default(true)}))
			.mutation(async ({ctx, input}) => {
				if (!(await ctx.umbreld.photos.removeSource(accountId(ctx), input.id, input.keepItems))) {
					throw new TRPCError({code: 'BAD_REQUEST', message: 'The built-in Umbrel source cannot be removed'})
				}
			}),
	}),
})
