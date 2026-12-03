import {useEffect} from 'react'

import {finishLogout} from '@/modules/auth/logout'
import {noteSignedIn} from '@/modules/auth/signed-in-page'
import {AUTH_TOKEN_LOCAL_STORAGE_KEY} from '@/modules/auth/token-renewal'
import {trpcReact} from '@/trpc/trpc'

// Clear a stale token at page load if umbreld reports we're not logged in.
// Without this, a stale token can cause WS auth failures and redirect loops
// because we have a tRPC split-link that prefers WS when a token exists.
export function AuthBootstrap() {
	const isLoggedInQ = trpcReact.user.isLoggedIn.useQuery(undefined)

	useEffect(() => {
		// Wait until the server answers definitively
		if (!isLoggedInQ.isSuccess) return

		// If the server says we're not logged in but a token exists locally,
		// it's stale (e.g., after session revocation, restore, or reinstall).
		const isLoggedIn = Boolean(isLoggedInQ.data)
		const hasAuthToken = Boolean(localStorage.getItem(AUTH_TOKEN_LOCAL_STORAGE_KEY))

		// Once signed in, this page reloads on its way back to the login page
		if (isLoggedIn) noteSignedIn()

		// If we're already logged in or there is no token to clear, do nothing.
		if (isLoggedIn || !hasAuthToken) return

		// Clear the stale token and hard-navigate to login page so guards and split-link
		// recompute state without a token. The session is over: what was kept about
		// its account goes with it, as on any sign-out (the wallpaper that would
		// paint behind the login page, Photos' year covers)
		finishLogout(localStorage, (path) => window.location.replace(path))
	}, [isLoggedInQ.isSuccess, isLoggedInQ.data])

	return null
}
