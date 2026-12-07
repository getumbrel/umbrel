import {QueryObserver, type QueryKey} from '@tanstack/react-query'

import {useWindowStore} from '@/modules/window-manager/store'
import {queryClient} from '@/trpc/query-client'
import type {trpcReact} from '@/trpc/trpc'
import {MS_PER_MINUTE} from '@/utils/date-time'

// The light half of the warm-ups: what the login page and the window layer
// need, with no feature code behind it. The login page is also its own entry
// (app-auth), and anything it imports statically is shared between that entry
// and the app's, which made Rollup split the app's shell into many small
// chunks. Section warm-ups that reach feature code live in ./index.ts.

export type TrpcUtils = ReturnType<typeof trpcReact.useUtils>

/** The windows that can be warmed. The same names as the window manager's `WindowId`. */
export type PrefetchSectionId = 'files' | 'photos' | 'app-store' | 'settings' | 'community-app-store' | 'edit-widgets'

// Warmed entries outlive react-query's 5 minute default, so a window first
// opened well after login still finds them. Directory listings and the like
// are heavier, so they keep the default.
export const warmGcTime = 60 * MS_PER_MINUTE

// A warm-up only fills in what is missing. Data that is merely stale is left
// to the window, which refreshes it when it mounts, as it always has: a refetch
// here could land its answer (and the re-renders it sets off) in the middle of
// the very open a press is warming for.
export const warm = {gcTime: warmGcTime, staleTime: Infinity}

// What a section's warm-up filled, and for which page: a window rendered ahead
// reads exactly this, so it is what has to stay in the cache until the window
// goes live (see retainSectionData and hasSectionData). tRPC keys a query as
// [path, {input, type}].
export const warmed = new Map<PrefetchSectionId, {pathnames: string[]; keys: QueryKey[]}>()
export const trpcKey = (path: string, input?: unknown): QueryKey => [
	path.split('.'),
	input === undefined ? {type: 'query'} : {input, type: 'query'},
]

// Who is signed in. Much of what the warm-ups ask for is the owner's alone,
// and umbreld refuses it to a member: asked for regardless, that is a refused
// request for each of them on every page a member loads.
type WarmUser = {role?: string; sambaEnabled?: boolean} | undefined
export const warmUser = (utils: TrpcUtils): Promise<WarmUser> =>
	utils.user.get.fetch(undefined, warm).catch(() => undefined)
export const isOwner = (user: WarmUser) => user?.role === 'owner'
// (as useShares decides who has shares over the network)
export const hasSambaShares = (user: WarmUser) => isOwner(user) || user?.sambaEnabled === true

// What Files' warm-up asks for besides its listing, for the one signed in
export const filesWarmPaths = (user: WarmUser) => [
	'user.get',
	'files.viewPreferences',
	'files.favorites',
	...(hasSambaShares(user) ? ['files.shares'] : []),
	'files.cloud.providers',
	'files.cloud.syncs',
	'files.cloud.accounts',
	...(isOwner(user)
		? ['files.listNetworkShares', 'files.externalDevices', 'files.memberShares']
		: // A member's "Shared with you" and the shared folder's root crumb
			['files.sharedWithMe']),
]

// Each warm-up is a few cache lookups when everything is already fresh:
// react-query's prefetch skips a query whose data hasn't gone stale. Repeat
// calls (idle, then dock pointerdown, then a click) therefore cost next to
// nothing, and are coalesced while one is running.
const running = new Map<string, Promise<void>>()
export function once(key: string, run: () => Promise<unknown>) {
	const existing = running.get(key)
	if (existing) return existing
	const promise = run()
		.catch(() => {})
		.then(() => {
			running.delete(key)
		})
	running.set(key, promise)
	return promise
}

// A failed warm-up is never an error: the window fetches for itself on mount
export const settle = (promises: Promise<unknown>[]) => Promise.allSettled(promises).then(() => undefined)

/**
 * Everything Home shows, asked for at once rather than one gate after
 * another. Widgets need the enabled list before their data can be asked for,
 * so that is the one step that waits.
 */
export function prefetchHome(utils: TrpcUtils) {
	return once('home', () =>
		settle([
			// (Shortcuts are the owner's)
			warmUser(utils).then((user) => (isOwner(user) ? utils.shortcuts.list.prefetch(undefined, warm) : undefined)),
			utils.apps.list.prefetch(undefined, warm),
			utils.notifications.get.prefetch(undefined, warm),
			utils.appStore.registry.prefetch(undefined, warm),
			utils.widget.enabled
				.fetch(undefined, warm)
				.then((widgets) =>
					settle(widgets.map((widgetId) => utils.widget.data.prefetch({widgetId}, {staleTime: Infinity}))),
				),
		]),
	)
}

/**
 * Keeps what a section's warm-up filled in the cache for as long as a window
 * rendered ahead reads it. That window doesn't subscribe to its queries (see
 * window-manager/slot-queries.tsx), so without this react-query would collect
 * them after their gcTime and the window, rendering again, would find nothing.
 * The observers are disabled: they fetch nothing and poll nothing.
 */
export function retainSectionData(id: PrefetchSectionId) {
	const keys = warmed.get(id)?.keys ?? []
	const releases = keys.map((queryKey) =>
		new QueryObserver(queryClient, {queryKey, enabled: false}).subscribe(() => {}),
	)
	return () => releases.forEach((release) => release())
}

/**
 * Whether a window rendered ahead has, in the cache, everything its warm-up
 * filled for the page it is opening on. When it hasn't (another page, or
 * something removed it), the window must go live at once rather than show
 * what it doesn't have.
 */
export function hasSectionData(id: PrefetchSectionId, pathname: string) {
	const entry = warmed.get(id)
	if (!entry) return false
	const samePage = entry.pathnames.some((covered) => stripSlash(covered) === stripSlash(pathname))
	return samePage && entry.keys.every((queryKey) => queryClient.getQueryData(queryKey) !== undefined)
}

// Compared as the router sees them: decoded (a folder with a space in its
// name), without a trailing slash
const stripSlash = (pathname: string) => {
	let decoded = pathname
	try {
		decoded = decodeURI(pathname)
	} catch {
		// A malformed escape stays as it is
	}
	return decoded.replace(/\/+$/, '')
}

// How long the page must have had nothing loading before warm-ups start
const QUIET_MS = 1000
const SETTLE_MAX_WAIT_MS = 15_000

/**
 * Resolves once the page is settled: no window moving, nothing loading for a
 * second, and the browser idle. Warming code and data for windows that aren't
 * open loads and evaluates chunks on the main thread. Started as soon as Home
 * mounted, it landed in the middle of a page's own first load (a deep link
 * straight into Files: 230 to 300 ms of extra long tasks before its rows).
 */
export function whenAppSettled(): Promise<void> {
	return new Promise((resolve) => {
		const startedAt = performance.now()
		let quietSince = startedAt
		const check = () => {
			const {phase} = useWindowStore.getState()
			const moving = phase === 'presenting' || phase === 'dismissing'
			if (moving || queryClient.isFetching() > 0) quietSince = performance.now()
			// A page that polls often may never be quiet for long: go after a while regardless
			const waitedLongEnough = performance.now() - startedAt > SETTLE_MAX_WAIT_MS
			if (performance.now() - quietSince < QUIET_MS && !waitedLongEnough) {
				setTimeout(check, 250)
				return
			}
			if ('requestIdleCallback' in window) requestIdleCallback(() => resolve(), {timeout: 2000})
			else setTimeout(resolve, 0)
		}
		setTimeout(check, 250)
	})
}
