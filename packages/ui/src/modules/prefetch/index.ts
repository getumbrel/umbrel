import {storefrontQueryOptions} from '@/features/app-store/data/storefront-query'
import {AppPage, AppStoreLayout, Category, Discover} from '@/features/app-store/routes'
import {USE_LIST_DIRECTORY_LOAD_ITEMS} from '@/features/files/constants'
import {toFsPath} from '@/features/files/hooks/use-navigate'
import {Files} from '@/features/files/routes'
import {getLastFilesPath} from '@/features/files/utils/last-files-path'
import {planSearch} from '@/features/photos/components/search/plan'
import {initialPageSize} from '@/features/photos/components/view-context'
import {isOnlyMine} from '@/features/photos/hooks/only-mine'
import {Photos} from '@/features/photos/routes'
import {SettingsContent, SettingsContentMobile} from '@/routes/settings'
import {queryClient} from '@/trpc/query-client'

import {
	filesWarmPaths,
	hasSambaShares,
	isOwner,
	once,
	settle,
	trpcKey,
	warm,
	warmed,
	warmGcTime,
	warmUser,
	type PrefetchSectionId,
	type TrpcUtils,
} from './data'
import {CommunityAppPage, CommunityAppStoreHome, EditWidgetsPage} from './lazy-routes'

export {
	hasSectionData,
	isOwner,
	prefetchHome,
	retainSectionData,
	warmUser,
	whenAppSettled,
	type PrefetchSectionId,
	type TrpcUtils,
} from './data'

// Whether the desktop layout applies (`lg`), read as layout.ts reads it, for
// the choices a window makes by size before it has mounted
const isDesktopWidth = () => typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches

/**
 * The code a window needs to render. The lazies are imported statically: the
 * route modules that hold them are already part of the app shell through the
 * window layer. (Reaching them through import() made each a dynamic entry of
 * its own, and Rollup then split the shell into a hundred-odd chunks that a
 * cold load had to fetch before its first paint.)
 */
export function preloadSectionChunks(id: PrefetchSectionId): Promise<unknown> {
	switch (id) {
		case 'files':
			return Files.preload()
		case 'photos':
			return Photos.preload()
		case 'app-store':
			return Promise.all([AppStoreLayout.preload(), Discover.preload(), AppPage.preload(), Category.preload()])
		case 'settings':
			// The desktop and phone layouts are separate chunks; the other one follows on idle
			return isDesktopWidth()
				? SettingsContent.preload().then(() => SettingsContentMobile.preload())
				: SettingsContentMobile.preload().then(() => SettingsContent.preload())
		case 'community-app-store':
			return Promise.all([CommunityAppStoreHome.preload(), CommunityAppPage.preload()])
		case 'edit-widgets':
			return EditWidgetsPage.preload()
	}
}

/**
 * The data a window shows on its first screen. Keys must match the hooks'
 * exactly (same inputs, same infinite/plain kind) or the window fetches anew
 * on mount and its content pops in a second time.
 *
 * What is the owner's alone is asked for only for the owner (see warmUser).
 */
async function prefetchData(id: PrefetchSectionId, utils: TrpcUtils, pathname?: string): Promise<void> {
	const user = await warmUser(utils)
	const owner = isOwner(user)
	switch (id) {
		case 'files':
			return settle([
				utils.files.favorites.prefetch(undefined, warm),
				...(hasSambaShares(user) ? [utils.files.shares.prefetch(undefined, warm)] : []),
				utils.files.cloud.providers.prefetch(undefined, warm),
				utils.files.cloud.syncs.prefetch(undefined, warm),
				utils.files.cloud.accounts.prefetch(undefined, warm),
				...(owner
					? [
							utils.files.listNetworkShares.prefetch(undefined, warm),
							utils.files.externalDevices.prefetch(undefined, warm),
							utils.files.memberShares.prefetch(undefined, warm),
						]
					: [utils.files.sharedWithMe.prefetch(undefined, warm)]),
				// Not the Samba password: a secret that only the sharing dialogs show,
				// so it is asked for when Files or one of them is in use, not at sign-in
				prefetchFilesListing(utils, pathname),
			])
		case 'photos':
			return settle([
				utils.photos.library.status.prefetch(undefined, warm),
				// (as the library is looked at: see useLibrarySummary)
				utils.photos.library.summary.prefetch(isOnlyMine() ? {mine: true} : undefined, warm),
				utils.photos.albums.list.prefetch(undefined, warm),
				utils.photos.sources.list.prefetch(undefined, warm),
				utils.search.status.prefetch(undefined, warm),
				utils.files.cloud.syncs.prefetch(undefined, warm),
				prefetchPhotosTimeline(utils, pathname),
			])
		case 'settings':
			return settle(
				[
					// Header
					utils.system.deviceName,
					utils.system.version,
					utils.system.getIpAddresses,
					utils.system.uptime,
					// Sidebar
					utils.system.systemDiskUsage,
					utils.system.systemMemoryUsage,
					utils.system.cpuUsage,
					utils.system.cpuTemperature,
					// Switches, so none renders its default first and then flips
					utils.user.is2faEnabled,
					...(owner
						? [
								// Header
								utils.systemNg.device.getIdentity,
								// Backups, storage
								utils.backups.getRepositories,
								utils.hardware.raid.getStatus,
								utils.hardware.internalStorage.getDevices,
								// Device info, and Live Usage's early "is there a GPU" hint so
								// the GPU card doesn't pop in after the first telemetry sample
								utils.systemNg.device.getSpecs,
								utils.hardware.gpu.getInfo,
								// More switches
								utils.wifi.supported,
								utils.wifi.connected,
								utils.apps.getTorEnabled,
								utils.update.getReleaseChannel,
								utils.system.isExternalDns,
							]
						: []),
				].map((query) => query.prefetch(undefined, warm)),
			)
		case 'app-store':
		case 'community-app-store':
			return settle([
				utils.appStore.registry.prefetch(undefined, warm),
				// (Community app stores are the owner's to add)
				...(owner ? [utils.appStore.repositories.prefetch(undefined, warm)] : []),
				queryClient.prefetchQuery({...storefrontQueryOptions(), staleTime: Infinity}),
			])
		case 'edit-widgets':
			return settle([utils.widget.enabled.prefetch(undefined, warm), utils.apps.list.prefetch(undefined, warm)])
	}
}

// Files opens on the last folder this account visited, or its home. The sort
// order is part of the listing's identity, so preferences come first.
async function prefetchFilesListing(utils: TrpcUtils, pathname?: string) {
	const [user, preferences] = await Promise.all([
		utils.user.get.fetch(undefined, warm),
		utils.files.viewPreferences.fetch(undefined, warm),
	])
	const route = pathname?.startsWith('/files/') ? pathname : getLastFilesPath(user?.userId)
	// Pseudo-routes have listings of their own that don't use files.list
	const isListable =
		route &&
		!route.startsWith('/files/Search') &&
		!route.startsWith('/files/Recents') &&
		!route.startsWith('/files/Trash') &&
		!route.startsWith('/files/Cloud') &&
		!route.startsWith('/files/Machines') &&
		route !== '/files/Apps'
	const path = isListable ? toFsPath(route) : (user?.homePath ?? '/Home')
	const input = {
		path,
		limit: USE_LIST_DIRECTORY_LOAD_ITEMS.INITIAL,
		sortBy: preferences?.sortBy ?? 'name',
		sortOrder: preferences?.sortOrder ?? 'ascending',
	}
	await utils.files.list.prefetch(input, {staleTime: Infinity, gcTime: warmGcTime})
	warmed.set('files', {
		// The pages this covers. A pseudo-route (Recents, Search, ...) lists through
		// queries of its own that aren't warmed here, so it covers none
		// (/files itself redirects to the home folder, so it is the home folder's page)
		pathnames: isListable && route ? [route] : route ? [] : [`/files${path}`, '/files'],
		keys: [...filesWarmPaths(user).map((procedure) => trpcKey(procedure)), trpcKey('files.list', input)],
	})
}

// The All timeline's first page, under the key the grid asks with. Only for
// the index route: other sections narrow the list in ways that are the
// listing's to work out.
async function prefetchPhotosTimeline(utils: TrpcUtils, pathname?: string) {
	if (pathname !== undefined && pathname !== '/photos' && pathname !== '/photos/') return
	const plan = planSearch({route: {}, text: '', tokens: [], smart: false, onlyMine: isOnlyMine()})
	if (plan.mode !== 'timeline') return
	await utils.photos.items.list.prefetchInfinite(
		{filter: plan.filter, limit: initialPageSize(!isDesktopWidth())},
		{initialCursor: undefined, pages: 1, getNextPageParam: (lastPage) => lastPage.nextCursor, staleTime: Infinity},
	)
}

/**
 * Warms a window: its code and its first screen's data. Resolves when both
 * are in (or have failed; it never rejects), so a caller can pre-render the
 * window right after without its content landing in pieces. `pathname` is
 * where the window will open, when that is known.
 */
export function prefetchSection(id: PrefetchSectionId, utils: TrpcUtils, {pathname}: {pathname?: string} = {}) {
	return once(`${id}:${pathname ?? ''}`, () => settle([preloadSectionChunks(id), prefetchData(id, utils, pathname)]))
}
