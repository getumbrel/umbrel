import {keepPreviousData} from '@tanstack/react-query'

import {trpcReact} from '@/trpc/trpc'

// The owner's network share configuration with mount status. Members use their
// authorized directory listings and must never render cached owner configuration.
export function useNetworkSharesQuery({enabled = true, poll = false}: {enabled?: boolean; poll?: boolean} = {}) {
	// Restoring a backup during onboarding browses shares before any account exists.
	// umbreld serves the configuration to the setup screens then, and there is nobody
	// signed in to ask about: that request fails, and is made again by every folder
	// that opens, so the role must not be waited on.
	const noAccountYet = trpcReact.user.exists.useQuery().data === false
	const userQ = trpcReact.user.get.useQuery(undefined, {enabled: !noAccountYet})
	const canManage = noAccountYet || userQ.data?.role === 'owner'
	const query = trpcReact.files.listNetworkShares.useQuery(undefined, {
		enabled: enabled && canManage,
		placeholderData: keepPreviousData,
		staleTime: 15_000,
		refetchInterval: poll ? 15_000 : false,
	})
	// Pick fields explicitly: spreading the observer result tracks every property,
	// so each consumer would re-render on every fetchStatus flip of the shared poll.
	return {
		data: canManage ? query.data : undefined,
		canManage,
		// Pending until the role is known, then until the configuration arrives.
		isPending: enabled && ((!noAccountYet && userQ.isPending) || (canManage && query.isPending)),
		isError: canManage && query.isError,
		error: canManage ? query.error : null,
		refetch: query.refetch,
	}
}
