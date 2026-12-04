import {useMemo} from 'react'

import {trpcReact} from '@/trpc/trpc'

// The accounts on the device, for whatever is shared between them: who there
// is to share with, and the name and avatar of whoever shares something.

export type Account = {userId: string; name: string; avatarUrl?: string}

// The account whose Photos this is
export function useMe() {
	return trpcReact.user.get.useQuery().data?.userId
}

// Whether there is anyone to share with. With one account nothing of sharing
// is offered, and Photos is as it was.
export function useHasOthers() {
	return (trpcReact.user.listAccounts.useQuery().data?.length ?? 0) > 1
}

// Every account on the device
export function useAccounts() {
	const {data} = trpcReact.user.listAccounts.useQuery()
	return useMemo(() => {
		const byId = new Map<string, Account>((data ?? []).map((account) => [account.userId, account]))
		// An account that has just been deleted may still be named by a list read before it was
		const account = (userId: string): Account => byId.get(userId) ?? {userId, name: userId}
		return {accounts: data as Account[] | undefined, account}
	}, [data])
}
