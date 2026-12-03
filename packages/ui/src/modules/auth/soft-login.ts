import {getQueryKey} from '@trpc/react-query'
import type {NavigateFunction} from 'react-router-dom'

import {isAppPath} from '@/modules/auth/app-path'
import {hasBeenSignedIn} from '@/modules/auth/signed-in-page'
import {prefetchHome, type TrpcUtils} from '@/modules/prefetch/data'
import {queryClient} from '@/trpc/query-client'
import {trpcReact} from '@/trpc/trpc'

// How long the login button may stay pending while Home's data comes in. Past
// this, Home opens anyway and fills in what is still on its way.
const HOME_PREFETCH_CAP_MS = 800

/**
 * Goes from the login page to `target` without reloading the document.
 *
 * A reload used to be the way: it threw everything away, painted a black frame
 * and a bare background, and drew the wallpaper again from scratch. It was
 * needed while the tRPC client bound the token at load; the links now read the
 * token on every request and the socket asks for its ticket when it connects.
 *
 * What the logged-out page leaves behind is small, because it always starts
 * from a fresh document: signing out reloads, and so does a page that finds
 * itself signed out (another tab signed out). A page that has had a session
 * all the same is refused below (see signed-in-page.ts). What there is:
 * - Cached answers given while logged out. Those nothing shows any more are
 *   dropped; those still on screen are asked again once Home is up.
 * - `user.isLoggedIn`, which the guards read. It flips to true in the same
 *   task as the navigation, so the desktop's guard never sees false and sends
 *   the page back to login.
 * - The socket. It never opens while logged out (without a token every request
 *   goes over HTTP, and a ticket can't be had), so there is none to reset; the
 *   first authenticated request opens it with a fresh ticket.
 *
 * Throws when the target isn't one of the app's pages; the caller then loads
 * it as a document, as before.
 */
export async function softLogin({
	utils,
	navigate,
	target,
}: {
	utils: TrpcUtils
	navigate: NavigateFunction
	target: URL
}) {
	if (target.origin !== window.location.origin || !isAppPath(target.pathname)) {
		throw new Error('Not an app page')
	}
	// What an earlier session left in memory (the Files clipboard, say) would
	// carry over to this one: only a reload clears it
	if (hasBeenSignedIn()) throw new Error('This page has been signed in before')

	// tRPC keys are [path, {input, type}]; the path alone names the procedure
	const isLoggedInPath = JSON.stringify(getQueryKey(trpcReact.user.isLoggedIn)[0])
	await queryClient.cancelQueries()
	queryClient.removeQueries({predicate: (query) => query.getObserversCount() === 0})
	const leftOver = queryClient
		.getQueryCache()
		.getAll()
		.filter((query) => JSON.stringify(query.queryKey[0]) !== isLoggedInPath)

	// Home's queries, now carrying the token, while the button still shows it's working
	await Promise.race([prefetchHome(utils), new Promise((resolve) => setTimeout(resolve, HOME_PREFETCH_CAP_MS))])

	navigate(target.pathname + target.search + target.hash, {replace: true})
	utils.user.isLoggedIn.setData(undefined, true)

	// Answers the login page still showed were given to a stranger
	for (const query of leftOver) void queryClient.invalidateQueries({queryKey: query.queryKey, exact: true})
}
