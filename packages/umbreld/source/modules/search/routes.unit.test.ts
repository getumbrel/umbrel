import {expect, test, vi} from 'vitest'

import type Umbreld from '../../index.ts'
import {PhotosHiddenLockedError} from '../photos/photos.ts'
import type {Context} from '../server/trpc/context.ts'
import routes from './routes.ts'

const principal = {sessionId: 'browser-session', accountId: 'Alice', actor: 'account'} as const

test('searches Hidden only while it is open for the session', async () => {
	let open = false
	const requireHiddenOpen = vi.fn((_: unknown, filter: {hidden?: boolean}) => {
		if (filter.hidden && !open) throw new PhotosHiddenLockedError()
	})
	const query = vi.fn(async () => ({understood: {chips: [], text: 'beach'}, results: [], total: 0}))
	const caller = routes.createCaller({
		umbreld: {
			auth: {authenticateApiCredentials: vi.fn(async () => principal)},
			photos: {requireHiddenOpen},
			search: {query},
		} as unknown as Umbreld,
		transport: 'express',
		request: {headers: {authorization: 'Bearer browser-access'}},
		response: {set: vi.fn()},
		principal,
		logger: {verbose: vi.fn(), error: vi.fn()},
		dangerouslyBypassAuthentication: false,
	} as unknown as Context)
	const inHidden = {query: 'beach', scope: 'photos', filter: {hidden: true}} as const

	await expect(caller.query(inHidden)).rejects.toMatchObject({code: 'FORBIDDEN', message: 'Hidden is locked'})
	expect(requireHiddenOpen).toHaveBeenCalledWith(principal, {hidden: true})
	expect(query).not.toHaveBeenCalled()

	open = true
	await expect(caller.query(inHidden)).resolves.toMatchObject({total: 0})
	expect(query).toHaveBeenCalledWith('Alice', 'beach', expect.objectContaining({filter: {hidden: true}}))

	// Anywhere else nothing hidden is looked in, so the lock isn't asked about
	requireHiddenOpen.mockClear()
	await caller.query({query: 'beach', scope: 'photos', filter: {favorite: true}})
	await caller.query({query: 'beach'})
	expect(requireHiddenOpen).not.toHaveBeenCalled()
	// … and only Photos has a Hidden to look in
	await expect(caller.query({query: 'beach', scope: 'everything', filter: {hidden: true}})).rejects.toMatchObject({
		code: 'BAD_REQUEST',
	})
})
