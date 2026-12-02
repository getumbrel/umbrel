import {prefetchGlobalDialog} from '@/modules/global-dialogs'
import {preloadSectionChunks, type PrefetchSectionId} from '@/modules/prefetch'

const sections: PrefetchSectionId[] = [
	'files',
	'photos',
	'settings',
	'app-store',
	'edit-widgets',
	'community-app-store',
]

// Warm the code behind the dock icons so the first click renders without a
// network wait or a Suspense fallback. These are static JS files, no auth
// needed. Run on desktop idle: loading a chunk also evaluates it, which is
// main-thread work best kept away from the moment of a click. Called again
// when the pointer reaches the dock as a fallback; repeat calls are free,
// since each lazy shares one load.
export function prefetchRouteChunks() {
	for (const id of sections) preloadSectionChunks(id).catch(() => {})
	import('@/features/machines').catch(() => {})
	import('@/features/machines/components/machines-index').catch(() => {})
	prefetchGlobalDialog('live-usage')
}
