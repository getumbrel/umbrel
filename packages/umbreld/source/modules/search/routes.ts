import {TRPCError} from '@trpc/server'
import z from 'zod'

import type {Principal} from '../auth/auth.ts'
import {lockedOut, filterSchema as photoFilterSchema} from '../photos/routes.ts'
import {privateProcedure, privateProcedureWithMembers, router} from '../server/trpc/trpc.ts'

import {SEARCH_SCOPES} from './types.ts'

const accountId = (context: {principal?: Principal}) => {
	if (!context.principal) throw new TRPCError({code: 'UNAUTHORIZED'})
	return context.principal.accountId
}

const text = z
	.string()
	.max(1000)
	.refine((value) => !value.includes('\0'), 'Search query cannot contain NUL')

export default router({
	status: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.search.status(accountId(ctx))),

	query: privateProcedureWithMembers
		.input(
			z
				.object({
					query: text,
					scope: z.enum(SEARCH_SCOPES).default('everything'),
					limit: z.number().int().positive().max(500).default(50),
					// Where a page starts: the `nextCursor` of the page before it
					cursor: z.number().int().min(0).max(100_000).optional(),
					// The Photos view being searched, exactly as photos.items.list
					// takes it, less `query` (the search text is the query here).
					// Hidden is searched only while it is open for the session, and
					// nothing else a search looks in has anything hidden.
					filter: photoFilterSchema.omit({query: true}).optional(),
					// The places the search is narrowed to, by the ids a response
					// names the places it understood by
					placeIds: z.array(z.string().max(32)).max(20).optional(),
				})
				.refine(({scope, filter}) => scope === 'photos' || !filter, 'Only the photos scope takes a Photos view'),
		)
		.query(async ({ctx, input}) => {
			if (input.filter?.hidden) {
				try {
					ctx.umbreld.photos.requireHiddenOpen(ctx.principal!, input.filter)
				} catch (error) {
					lockedOut(error)
				}
			}
			return ctx.umbreld.search.query(accountId(ctx), input.query, input)
		}),

	// Whether the models read the library, and how far along each kind of
	// work on it is. Turning it off or on is the owner's to do.
	indexing: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.search.indexing(accountId(ctx))),
	setIndexing: privateProcedure
		.input(z.object({enabled: z.boolean()}))
		.mutation(({ctx, input}) => ctx.umbreld.search.setIndexing(input.enabled)),

	// The folders the models are to leave alone: an account's own, in its home
	excludedFolders: privateProcedureWithMembers.query(({ctx}) => ctx.umbreld.search.excludedFolders(accountId(ctx))),
	setExcludedFolders: privateProcedureWithMembers
		.input(z.object({paths: z.array(text).max(100)}))
		.mutation(async ({ctx, input}) => {
			try {
				return await ctx.umbreld.search.setExcludedFolders(accountId(ctx), input.paths)
			} catch (error) {
				if (error instanceof Error && error.message === '[search-invalid-excluded-folder]') {
					throw new TRPCError({code: 'BAD_REQUEST', message: 'Excluded folders must be inside your home folder'})
				}
				throw error
			}
		}),

	// Whether the models leave films and TV episodes alone: the owner's to see and to change
	filmsExcluded: privateProcedure.query(({ctx}) => ctx.umbreld.search.filmsExcluded()),
	setFilmsExcluded: privateProcedure
		.input(z.object({excluded: z.boolean()}))
		.mutation(({ctx, input}) => ctx.umbreld.search.setFilmsExcluded(input.excluded)),

	// Whether the models read on a GPU: the owner's to see and to change
	indexingOnGpu: privateProcedure.query(({ctx}) => ctx.umbreld.search.indexingOnGpu()),
	setIndexingOnGpu: privateProcedure
		.input(z.object({enabled: z.boolean()}))
		.mutation(({ctx, input}) => ctx.umbreld.search.setIndexingOnGpu(input.enabled)),

	// TEMPORARY: remove before the public launch (see Search#reanalyze).
	// Everything the models have read is thrown away and read again: the owner's to do.
	reanalyze: privateProcedure.mutation(({ctx}) => ctx.umbreld.search.reanalyze()),

	// Exactly one of `path` (a virtual Files path) or `photoId`
	insights: privateProcedureWithMembers
		.input(z.union([z.object({path: text}), z.object({photoId: z.string().regex(/^[a-f0-9]{64}$/)})]))
		.query(async ({ctx, input}) => {
			// A photo is asked about as Photos would show it: a hidden one only
			// with Hidden open (Files paths are Files' to authorize)
			if ('photoId' in input && !(await ctx.umbreld.photos.resolveItem(ctx.principal!, input.photoId))) return {}
			return ctx.umbreld.search.insights(accountId(ctx), input)
		}),
})
