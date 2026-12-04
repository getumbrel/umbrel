import {useQueryClient} from '@tanstack/react-query'
import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode} from 'react'

import {SEARCH_QUERY_KEY} from '@/features/photos/hooks/use-search'
import {trpcReact} from '@/trpc/trpc'

type PhotosHidden = {
	// Whether Hidden has been opened with the password since Photos was
	// opened. It stays open from page to page, and is locked again when Photos
	// is closed: the state lives and dies with the provider.
	unlocked: boolean
	// Rejects with the server's error when the password is wrong
	unlock: (password: string) => Promise<void>
	lock: () => void
	// Whose photos Hidden is narrowed to: one of the people who are always
	// hidden (see HiddenPeople), picked from the row above its photos. Nobody
	// until someone is picked, and nobody again once Hidden is left or locked.
	person: string | undefined
	setPerson: (id: string | undefined) => void
}

const PhotosHiddenContext = createContext<PhotosHidden | undefined>(undefined)

// tRPC's query-key prefix for every photos.items.list query (use-items.ts
// has the same, and imports this file). A search made in Hidden has its
// filter at the same place.
const ITEMS_LIST_KEY = [['photos', 'items', 'list']] as const
const HIDDEN_PEOPLE_KEY = [['photos', 'hidden', 'people']] as const
const COUNT_PHOTOS_KEY = [['photos', 'people', 'countPhotos']] as const
const isHiddenList = ({queryKey}: {queryKey: readonly unknown[]}) =>
	(queryKey[1] as {input?: {filter?: {hidden?: boolean}}} | undefined)?.input?.filter?.hidden === true

// Hidden's lock. Unlocking is the server's to grant (it checks the password
// and from then on answers for hidden items); this only remembers that it
// has, so the rest of Photos knows whether Hidden's list can be asked for.
// Locked, nothing of Hidden is left behind in the browser either: its lists
// are dropped from the cache, not merely unmounted.
export function PhotosHiddenProvider({children}: {children: ReactNode}) {
	const [unlocked, setUnlocked] = useState(false)
	const [person, setPerson] = useState<string>()
	const queryClient = useQueryClient()
	const {client} = trpcReact.useUtils()

	const dropLists = useCallback(() => {
		queryClient.removeQueries({queryKey: ITEMS_LIST_KEY, predicate: isHiddenList})
		queryClient.removeQueries({queryKey: SEARCH_QUERY_KEY, predicate: isHiddenList})
		// … and who is in it, and how much of each
		queryClient.removeQueries({queryKey: HIDDEN_PEOPLE_KEY})
		queryClient.removeQueries({queryKey: COUNT_PHOTOS_KEY})
	}, [queryClient])
	const unlock = useCallback(
		async (password: string) => {
			await client.photos.hidden.unlock.mutate({password})
			setUnlocked(true)
		},
		[client],
	)
	const lock = useCallback(() => {
		setUnlocked(false)
		setPerson(undefined)
		// The server locks itself in time if this never reaches it
		void client.photos.hidden.lock.mutate().catch(() => undefined)
	}, [client])

	// Once nothing is asking for them any more: the lists stop being asked
	// for in the render that locks
	useEffect(() => {
		if (!unlocked) dropLists()
	}, [unlocked, dropLists])
	// Photos closing locks Hidden, if it was open
	const wasUnlocked = useRef(false)
	useEffect(() => {
		wasUnlocked.current = unlocked
	}, [unlocked])
	useEffect(
		() => () => {
			if (!wasUnlocked.current) return
			void client.photos.hidden.lock.mutate().catch(() => undefined)
			dropLists()
		},
		[client, dropLists],
	)

	const value = useMemo(() => ({unlocked, unlock, lock, person, setPerson}), [unlocked, unlock, lock, person])
	return <PhotosHiddenContext value={value}>{children}</PhotosHiddenContext>
}

export function usePhotosHidden() {
	const ctx = useContext(PhotosHiddenContext)
	if (!ctx) throw new Error('usePhotosHidden must be used within <PhotosHiddenProvider />')
	return ctx
}

// Whether anything is hidden: what the sidebar's lock and Hidden's own page
// go by. Not how many, which is nobody's to know before the password.
export const useHiddenStatus = () => trpcReact.photos.hidden.status.useQuery()
