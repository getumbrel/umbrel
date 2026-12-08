import {useQueryClient, type QueryClient} from '@tanstack/react-query'
import {getQueryKey} from '@trpc/react-query'
import {useMemo} from 'react'

import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {ITEMS_LIST_KEY, useItemCache} from '@/features/photos/hooks/use-items'
import {SEARCH_QUERY_KEY} from '@/features/photos/hooks/use-search'
import {RouterOutput, trpcReact} from '@/trpc/trpc'

// Someone Photos has recognised across the library; unnamed until the user
// says who it is
export type Person = RouterOutput['photos']['people']['list'][number]

// The people worth showing first: those with names, then the faces seen most
export function sortPeople(people: readonly Person[]): Person[] {
	return [...people].sort((a, b) => Number(Boolean(b.name)) - Number(Boolean(a.name)) || b.count - a.count)
}

// Someone else already going by this name — naming a second person the same
// is almost always the same person recognised twice, so the UI offers to
// merge instead of making a duplicate
export function findNamesake(people: readonly Person[], name: string, exceptId: string) {
	const wanted = name.trim().toLocaleLowerCase()
	if (!wanted) return undefined
	return people.find((person) => person.id !== exceptId && person.name?.trim().toLocaleLowerCase() === wanted)
}

// The visible people (or the hidden ones), in display order
export function usePeople({hidden = false, enabled = true}: {hidden?: boolean; enabled?: boolean} = {}) {
	const query = trpcReact.photos.people.list.useQuery({hidden}, {enabled})
	const people = useMemo(() => sortPeople(query.data ?? []), [query.data])
	return {people, isLoading: query.isLoading, isError: query.isError, refetch: query.refetch}
}

export function usePerson(id: string | undefined) {
	const {people} = usePeople({enabled: id !== undefined})
	// A hidden person's page is still reachable (from the hidden shelf)
	const hidden = usePeople({hidden: true, enabled: id !== undefined && !people.some((person) => person.id === id)})
	return id === undefined ? undefined : (people.find((p) => p.id === id) ?? hidden.people.find((p) => p.id === id))
}

// The people whose photos are hidden, in display order: nobody while Hidden is locked
export function useHiddenPeople() {
	const {unlocked} = usePhotosHidden()
	const query = trpcReact.photos.hidden.people.useQuery(undefined, {enabled: unlocked})
	const people = useMemo(() => (unlocked ? sortPeople(query.data ?? []) : []), [unlocked, query.data])
	return {people, isLoading: unlocked && query.isLoading}
}

// "Is this also Anna?": someone unnamed whom recognition takes for someone
// named, seen at another age or from another side
export type PersonSuggestion = RouterOutput['photos']['people']['suggestions'][number]

// The questions worth asking, likeliest first. Answering one takes it off
// the list at once: yes is a merge (usePeopleActions), no is `dismiss`,
// after which recognition never offers the two as one again.
export function usePersonSuggestions({enabled = true}: {enabled?: boolean} = {}) {
	const queryClient = useQueryClient()
	const utils = trpcReact.useUtils()
	const query = trpcReact.photos.people.suggestions.useQuery(undefined, {enabled})
	const answered = async (candidateId: string) => {
		// A read already on its way would bring the question back
		await utils.photos.people.suggestions.cancel()
		utils.photos.people.suggestions.setData(undefined, (suggestions) =>
			suggestions?.filter((suggestion) => suggestion.candidate.id !== candidateId),
		)
	}
	const dismiss = trpcReact.photos.people.dismissSuggestion.useMutation({
		onMutate: ({candidateId}) => answered(candidateId),
		onSettled: () => {
			if (isLastToSettle(queryClient)) void utils.photos.people.invalidate()
		},
	})
	return {
		suggestions: query.data ?? [],
		// Whether it is known yet if there is anything to ask: a read that failed asks nothing
		isLoading: enabled && query.isLoading,
		answered,
		dismiss: dismiss.mutateAsync,
	}
}

const PEOPLE_KEY = getQueryKey(trpcReact.photos.people)
// More of someone's faces than their cover (see usePersonFaces), which any change to who is who may change
export const PERSON_FACES_KEY = ['photos-person-faces'] as const
const PEOPLE_LIST_KEY = getQueryKey(trpcReact.photos.people.list)
// Whether the change now settling is the only one still on its way (it
// counts itself until it has settled). A read asked for while another is
// under way comes back without that one and undoes it on screen, so the last
// change to settle does the reading for all of them.
const isLastToSettle = (queryClient: QueryClient) => queryClient.isMutating({mutationKey: PEOPLE_KEY}) === 1
const listsHidden = (queryKey: readonly unknown[]) =>
	(queryKey[1] as {input?: {hidden?: boolean}} | undefined)?.input?.hidden ?? false

// Every change shows at once in the cached lists and is confirmed (or put
// right) by the refetch that follows — a name typed under a face must not
// wait on a round trip to appear. A read begun before the change would put
// the lists back as they were, so each change first cancels those under way.
export function usePeopleActions() {
	const queryClient = useQueryClient()
	const utils = trpcReact.useUtils()
	const {remove: dropFromLists, recover: rereadLists} = useItemCache()
	// Rewrites both cached lists; `hidden` says which one is being rewritten
	const rewrite = (update: (people: Person[], hidden: boolean) => Person[]) => {
		for (const [queryKey] of queryClient.getQueriesData<Person[]>({queryKey: PEOPLE_LIST_KEY})) {
			queryClient.setQueryData<Person[]>(queryKey, (people) => people && update(people, listsHidden(queryKey)))
		}
	}
	const known = () =>
		queryClient.getQueriesData<Person[]>({queryKey: PEOPLE_LIST_KEY}).flatMap(([, people]) => people ?? [])
	// The questions ("Is this also Anna?") are about people as they were when
	// they were asked for, and asking again takes seconds on a large library:
	// a change to someone a question is about is made to the questions held,
	// too, so none is put that the change has already answered or made
	// nonsense of. (A read under way would bring them back as they were.)
	const reask = async (update: (suggestions: PersonSuggestion[]) => PersonSuggestion[]) => {
		await utils.photos.people.suggestions.cancel()
		utils.photos.people.suggestions.setData(undefined, (suggestions) => suggestions && update(suggestions))
	}
	const refresh = () => {
		if (isLastToSettle(queryClient)) void utils.photos.people.invalidate()
		void utils.photos.hidden.people.invalidate()
		// A lightbox's "who is in this" carries names too
		void utils.photos.items.get.invalidate()
		void queryClient.invalidateQueries({queryKey: PERSON_FACES_KEY})
	}
	const settle = {onSettled: refresh}

	const rename = trpcReact.photos.people.rename.useMutation({
		onMutate: async ({id, name}) => {
			await utils.photos.people.list.cancel()
			const named = name.trim() || undefined
			rewrite((people) => people.map((p) => (p.id === id ? {...p, name: named} : p)))
			// Whoever a question is asked about goes by their new name in it;
			// with no name there is nobody to ask about, and someone given a
			// name is no longer a stranger to ask of
			await reask((suggestions) =>
				suggestions.flatMap((suggestion) => {
					if (suggestion.candidate.id === id) return named ? [] : [suggestion]
					if (suggestion.person.id !== id) return [suggestion]
					return named ? [{...suggestion, person: {...suggestion.person, name: named}}] : []
				}),
			)
		},
		...settle,
	})
	const merge = trpcReact.photos.people.merge.useMutation({
		onMutate: async ({into, ids}) => {
			await utils.photos.people.list.cancel()
			const gone = new Set(ids)
			// Their photos join the survivor's; the true count (some photos hold
			// both) arrives with the refetch
			const gained = known().reduce((sum, p) => (gone.has(p.id) ? sum + p.count : sum), 0)
			rewrite((people) =>
				people.filter((p) => !gone.has(p.id)).map((p) => (p.id === into ? {...p, count: p.count + gained} : p)),
			)
			// A question about anyone who has just become someone else was
			// asked of who they were
			await reask((suggestions) =>
				suggestions.filter(({person, candidate}) => !gone.has(person.id) && !gone.has(candidate.id)),
			)
		},
		onSettled: () => {
			refresh()
			// The merged-away person's timeline is the survivor's now, and so is
			// every search that was narrowed to either of them
			void utils.photos.items.list.invalidate()
			void utils.search.query.invalidate()
		},
	})
	// Taken apart: the person goes at once, name and all. Who their faces are
	// then (people already here, or new ones to name) only the server can say,
	// and says in the lists read again.
	const unmerge = trpcReact.photos.people.unmerge.useMutation({
		onMutate: async ({id}) => {
			await utils.photos.people.list.cancel()
			rewrite((people) => people.filter((p) => p.id !== id))
			// Nothing is asked about someone who is no longer anyone
			await reask((suggestions) => suggestions.filter(({person, candidate}) => person.id !== id && candidate.id !== id))
		},
		onSettled: () => {
			refresh()
			// Their timeline is nobody's now, the photos in it are other people's,
			// and a face placed with someone whose photos are hidden takes its photo there
			void utils.photos.items.list.invalidate()
			void utils.search.query.invalidate()
			void utils.photos.hidden.status.invalidate()
		},
	})
	const setHidden = trpcReact.photos.people.setHidden.useMutation({
		onMutate: async ({id, hidden}) => {
			await utils.photos.people.list.cancel()
			const person = known().find((p) => p.id === id)
			rewrite((people, listHidden) => {
				const rest = people.filter((p) => p.id !== id)
				return person && listHidden === hidden ? [...rest, {...person, isHidden: hidden}] : rest
			})
			// Nothing is asked about someone put out of sight
			if (hidden) {
				await reask((suggestions) =>
					suggestions.filter(({person, candidate}) => person.id !== id && candidate.id !== id),
				)
			}
		},
		...settle,
	})
	// A cover chosen shows at once. Where the person's face is in the photo
	// chosen is not something a grid of photos knows, so the photo is asked
	// for that (one item, and often one the viewer has just had open) and the
	// face put in the lists then: the lists read again are what a large
	// library takes seconds over, and until they came the old face stood.
	const setCover = trpcReact.photos.people.setCover.useMutation({
		onMutate: ({id, itemId}) => {
			if (!itemId) return
			void utils.photos.items.get
				.fetch({id: itemId}, {staleTime: 30_000})
				.then((item) => {
					const face = item?.people.find((person) => person.id === id)?.face
					if (!item || !face) return
					const cover = {itemId, face, width: item.width, height: item.height, tint: item.tint}
					rewrite((people) => people.map((p) => (p.id === id ? {...p, cover} : p)))
				})
				// (The lists read again will say)
				.catch(() => {})
		},
		...settle,
	})
	// Everything they are in moves to Hidden, or back: which items those are only
	// the server knows, so the lists are read again. The ones nobody is looking
	// at are dropped, or what is now hidden would show in them for a moment.
	// The person leaves where they were at once: People when their photos are
	// hidden, Hidden's row of who is always hidden when they stop being.
	const setPhotosHidden = trpcReact.photos.people.setPhotosHidden.useMutation({
		onMutate: async ({ids, hidden}) => {
			const gone = new Set(ids)
			if (hidden) {
				await utils.photos.people.list.cancel()
				rewrite((people) => people.filter((person) => !gone.has(person.id)))
			} else {
				await utils.photos.hidden.people.cancel()
				utils.photos.hidden.people.setData(undefined, (people) => people?.filter((person) => !gone.has(person.id)))
			}
		},
		onSettled: () => {
			queryClient.removeQueries({queryKey: ITEMS_LIST_KEY, type: 'inactive'})
			queryClient.removeQueries({queryKey: SEARCH_QUERY_KEY, type: 'inactive'})
			rereadLists()
			refresh()
			void utils.photos.hidden.status.invalidate()
		},
	})
	// "This isn't them": the items leave the person's timeline at once
	const removeItems = trpcReact.photos.people.removeItems.useMutation({
		onMutate: ({id, ids}) => dropFromLists(ids, (filter) => filter.personIds?.includes(id) ?? false),
		onSettled: () => {
			refresh()
			void utils.photos.items.list.invalidate()
			// A ranked search of their photos lost the items too (see
			// useItemCache.remove) and, had this failed, must get them back
			void utils.search.query.invalidate()
		},
	})
	return {
		renamePerson: rename.mutateAsync,
		mergePeople: merge.mutateAsync,
		unmergePerson: unmerge.mutateAsync,
		setPersonHidden: setHidden.mutateAsync,
		setPhotosHidden: setPhotosHidden.mutateAsync,
		setPersonCover: setCover.mutateAsync,
		removeFromPerson: removeItems.mutateAsync,
	}
}
