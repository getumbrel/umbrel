import {clearBootWallpaper} from './boot-wallpaper.ts'
import {AUTH_TOKEN_LOCAL_STORAGE_KEY, clearAuthToken} from './token-renewal.ts'

type AuthTokenStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem' | 'length' | 'key'>

// Every way a session ends here comes through this: signing out, the server
// refusing the token (revoked or expired, see trpc.ts), and a page that loads
// with a token the server no longer takes (AuthBootstrap)
export function finishLogout(storage: AuthTokenStorage, redirect: (path: string) => void) {
	clearAuthToken(storage)
	clearBootWallpaper(storage)
	forgetAccountKeys(storage)
	redirect('/login')
}

export function finishLogoutOnUnauthorized(
	error: unknown,
	storage: AuthTokenStorage,
	redirect: (path: string) => void,
) {
	const isUnauthorized =
		typeof error === 'object' &&
		error !== null &&
		'data' in error &&
		(error as {data?: {code?: string}}).data?.code === 'UNAUTHORIZED'
	if (!isUnauthorized || !storage.getItem(AUTH_TOKEN_LOCAL_STORAGE_KEY)) return false

	finishLogout(storage, redirect)
	return true
}

// What is kept in the browser about an account, beyond its preferences, and
// must not outlive its sign-out, by the start of its keys:
// - photos:covers: what Photos keeps to draw the Library's years at once on a
//   return visit, which says where the account travelled and when (see
//   features/photos/components/timeline-cards/cover-store.ts)
const ACCOUNT_KEY_PREFIXES = ['photos:covers:']

export function forgetAccountKeys(storage: Pick<Storage, 'length' | 'key' | 'removeItem'>) {
	try {
		const keys: string[] = []
		for (let index = 0; index < storage.length; index++) {
			const key = storage.key(index)
			if (key && ACCOUNT_KEY_PREFIXES.some((prefix) => key.startsWith(prefix))) keys.push(key)
		}
		for (const key of keys) storage.removeItem(key)
	} catch {
		// Storage is not to be had: there is nothing kept in it either
	}
}

export function finishBrowserLogout() {
	finishLogout(window.localStorage, (path) => {
		window.location.href = path
	})
}
