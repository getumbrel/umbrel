import {useQuery, useQueryClient} from '@tanstack/react-query'

import {PERSON_FACES_KEY, type Person} from '@/features/photos/hooks/use-people'
import {trpcReact} from '@/trpc/trpc'

// Someone's face somewhere other than their cover: the photo it is in and
// where in it, as a cover carries it, so the same circle can be drawn of it
export type PersonFace = Person['cover']

// One face says who the cover is of. Several, from photos far apart, say who
// the person is: whether the stranger about to be named is who they seem,
// whether the two about to be made one are. So where that is being decided
// (a name being typed under an unnamed face, a merge being asked about) a
// handful more of their faces are fetched and shown.
//
// People only lists a cover each. The rest are found the way the person's
// own page finds them: their photos, newest first, and for the few chosen
// from across those, where in each the person is. (Across the most recent of
// them, for someone in a great many: far enough apart to tell a person by.)

// How many of a person's photos are looked through for faces to show
const LOOKED_THROUGH = 120
// How many faces are kept
export const FACES_KEPT = 6
// ... of this many looked at: the smallest of them (someone at the back of a
// group, a face in a crowd) are left out
const FACES_CONSIDERED = 9

// `count` evenly spaced places in a list `length` long: from the newest photo
// to the oldest, never two that stand together while there are others
export function spread(length: number, count: number): number[] {
	if (count <= 0 || length <= 0) return []
	if (length <= count) return Array.from({length}, (_, index) => index)
	if (count === 1) return [0]
	return Array.from({length: count}, (_, index) => Math.round((index * (length - 1)) / (count - 1)))
}

// The order to show `length` things in so that whichever comes next is as
// far as can be from those already shown: the first, the last, the middle,
// then what lies between. Any number taken from the front is then a spread
// of its own, and going through them in turn moves across the years, not
// along them.
export function apart(length: number): number[] {
	const order: number[] = []
	const left = new Set(Array.from({length}, (_, index) => index))
	while (left.size > 0) {
		let next = -1
		let farthest = -1
		for (const index of left) {
			const nearest = order.length > 0 ? Math.min(...order.map((taken) => Math.abs(taken - index))) : Infinity
			if (nearest > farthest) {
				farthest = nearest
				next = index
			}
		}
		order.push(next)
		left.delete(next)
	}
	return order
}

// The app's own connection, which a hook hands over (the other client there is
// asks one at a time, each a request of its own)
type Client = ReturnType<typeof trpcReact.useUtils>['client']

async function fetchFaces(
	client: Client,
	id: string,
	coverItemId: string | undefined,
	// Whoever asked has gone: what has not been answered need not be
	signal: AbortSignal,
): Promise<PersonFace[]> {
	// Photographs only: a video's picture is one frame of it, and not always the one they are in
	const page = await client.photos.items.list.query(
		{filter: {personIds: [id], kind: 'photo'}, limit: LOOKED_THROUGH},
		{signal},
	)
	// The cover is the one face of theirs already on show
	const items = page.items.filter((item) => item.id !== coverItemId)
	const looked = await Promise.all(
		spread(items.length, FACES_CONSIDERED).map(async (index) => {
			const {id: itemId} = items[index]
			// Where they are in a photo is the photo's to say (as a cover chosen learns it, see usePeopleActions)
			const item = await client.photos.items.get.query({id: itemId}, {signal}).catch(() => undefined)
			const face = item?.people.find((person) => person.id === id)?.face
			if (!item || !face) return undefined
			return {itemId, face, width: item.width, height: item.height, tint: item.tint} satisfies PersonFace
		}),
	)
	const found = looked.filter((face) => face !== undefined)
	// The largest faces are the ones a person is told by. Kept in the order
	// their photos were taken, so that those shown first are far apart in time.
	const size = (face: PersonFace) => face.face.width * face.width * face.face.height * face.height
	const kept = new Set([...found].sort((a, b) => size(b) - size(a)).slice(0, FACES_KEPT))
	const faces = found.filter((face) => kept.has(face))
	return apart(faces.length).map((index) => faces[index])
}

type Whose = {id: string; cover?: PersonFace; count?: number}

const facesQuery = (client: Client, person: Whose) => ({
	// The cover is not among them: another cover is another answer. (The
	// connection asked is no part of what is asked.)
	// eslint-disable-next-line @tanstack/query/exhaustive-deps
	queryKey: [...PERSON_FACES_KEY, person.id, person.cover?.itemId ?? null] as const,
	queryFn: ({signal}: {signal: AbortSignal}) => fetchFaces(client, person.id, person.cover?.itemId, signal),
	// Good until something is done to someone (usePeopleActions says when):
	// a window come back to is no reason to ask about everyone looked at again
	staleTime: 5 * 60_000,
	gcTime: 5 * 60_000,
	refetchOnWindowFocus: false,
	refetchOnReconnect: false,
	retry: false,
})

// Whether there is anything to fetch: someone in one photo has their cover and no more
const hasMore = (person: Whose) => (person.count ?? 2) > 1

// More of a person's faces, the first of them furthest apart: up to
// FACES_KEPT, none of them the cover. Undefined until they are known (and for
// good where they can't be read: the cover is then all there is to show).
export function usePersonFaces(person: Whose, {enabled = true}: {enabled?: boolean} = {}): PersonFace[] | undefined {
	const {client} = trpcReact.useUtils()
	const query = useQuery({...facesQuery(client, person), enabled: enabled && hasMore(person)})
	return hasMore(person) ? query.data : NONE
}
const NONE: PersonFace[] = []

// Asks for them ahead of where they will be shown (a merge about to be asked
// about), so they are there with the question
export function usePrefetchPersonFaces() {
	const queryClient = useQueryClient()
	const {client} = trpcReact.useUtils()
	return (person: Whose) => {
		if (hasMore(person)) void queryClient.prefetchQuery(facesQuery(client, person))
	}
}
