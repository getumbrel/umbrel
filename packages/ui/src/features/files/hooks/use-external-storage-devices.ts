import {keepPreviousData} from '@tanstack/react-query'

import {useSlotLive} from '@/modules/window-manager/slot-queries'
import {trpcReact} from '@/trpc/trpc'

// Shared, read-only inventory for Files and Storage Manager. The server excludes
// USB disks backing the running system, internal drives, and network shares.
export function useExternalStorageDevices({enabled = true}: {enabled?: boolean} = {}) {
	const utils = trpcReact.useUtils()
	const userQ = trpcReact.user.get.useQuery()
	// Also used during onboarding, before an owner account exists.
	const canList = enabled && userQ.data?.role !== 'member'
	// Held while this is in a window rendered ahead and not yet shown
	const live = useSlotLive()

	trpcReact.eventBus.listen.useSubscription(
		{event: 'files:external-storage:change'},
		{
			enabled: canList && live,
			onData() {
				utils.files.externalDevices.invalidate()
			},
			onError(err) {
				console.error('eventBus.listen(files:external-storage:change) subscription error', err)
			},
		},
	)

	return trpcReact.files.externalDevices.useQuery(undefined, {
		placeholderData: keepPreviousData,
		// Physical removal can miss the mount event. Poll while drives are present,
		// and more slowly when empty in case a connection event was missed.
		refetchInterval: (query) => (query.state.data?.length ? 5000 : 30_000),
		staleTime: 0,
		enabled: canList,
	})
}
