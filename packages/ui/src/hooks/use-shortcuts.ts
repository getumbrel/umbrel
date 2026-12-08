import {trpcReact, type RouterOutput} from '@/trpc/trpc'

export type Shortcut = RouterOutput['shortcuts']['list'][number]

export function useShortcuts() {
	const utils = trpcReact.useUtils()

	// Shortcuts are the owner's: a member has none, and is refused the list
	const userQ = trpcReact.user.get.useQuery()
	const isOwner = userQ.data?.role === 'owner'
	const listQuery = trpcReact.shortcuts.list.useQuery(undefined, {
		staleTime: Infinity,
		enabled: isOwner,
	})

	const addMutation = trpcReact.shortcuts.add.useMutation({
		onSuccess: () => utils.shortcuts.list.invalidate(),
	})

	const removeMutation = trpcReact.shortcuts.remove.useMutation({
		onSuccess: () => utils.shortcuts.list.invalidate(),
	})

	return {
		shortcuts: listQuery.data,
		// Until it's known whether there are any: the list is asked for only once the
		// one signed in is known to be the owner
		isLoading: userQ.isLoading || (isOwner && listQuery.isLoading),
		addAsync: addMutation.mutateAsync,
		isAdding: addMutation.isPending,
		remove: removeMutation.mutate,
		isRemoving: removeMutation.isPending,
	}
}
