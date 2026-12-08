import {useSyncExternalStore} from 'react'

import type {Person} from '@/features/photos/hooks/use-people'

// A merge can't be taken back, so every way into one asks first, and shows
// what it is asking: the faces of everyone who is about to become one person,
// and who that person will be (see MergeDialog, which Photos keeps mounted).
// Whoever wants a merge asks here and is told whom to merge into, or null
// when the answer was no.

// Someone in a merge. All that is certain of them is who they are: a face
// and a count are shown where they are known.
export type MergeParty = Pick<Person, 'id' | 'name'> & {cover?: Person['cover']; count?: number}

export type MergeQuestion = {
	// Everyone involved, the one who will remain included
	people: readonly MergeParty[]
	// Who remains, where that is already decided (their name was just typed).
	// Left out, it is whoever matters most (see orderParties), and where the
	// people go by more than one name, the dialog asks which to keep.
	into?: string
}

type Asked = MergeQuestion & {answer: (into: string | null) => void}

let asked: Asked | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

// Resolves to the id of the person to merge the others into, or null
export function confirmMerge(question: MergeQuestion) {
	// One at a time: a question asked over another answers the first no
	asked?.answer(null)
	return new Promise<string | null>((resolve) => {
		asked = {...question, answer: resolve}
		tell()
	})
}

// (`null` for the question: whichever is being asked, if one is)
export function answerMerge(question: MergeQuestion | null, into: string | null) {
	if (!asked || (question && asked !== question)) return
	const {answer} = asked
	asked = null
	answer(into)
	tell()
}

// The merge being asked about, if one is
export const useMergeQuestion = (): MergeQuestion | null => useSyncExternalStore(subscribe, () => asked)

const sameName = (name: string) => name.trim().toLocaleLowerCase()

// Those merging, in the order they matter: a name outranks none, then
// whoever is in more photos. The first is who remains unless told otherwise:
// their name, their cover and their page are what a merge keeps.
export function orderParties(people: readonly MergeParty[]): MergeParty[] {
	return [...people].sort(
		(a, b) => Number(Boolean(b.name?.trim())) - Number(Boolean(a.name?.trim())) || (b.count ?? 0) - (a.count ?? 0),
	)
}

// The names a merge has to choose between: each name the people go by, once,
// with the person who would keep it (of two who share a name, the one in more
// photos). A merge keeps one name, so more than one here is a question.
export function namesToKeep(people: readonly MergeParty[]): {id: string; name: string}[] {
	const names = new Map<string, {id: string; name: string}>()
	for (const person of orderParties(people)) {
		const name = person.name?.trim()
		if (name && !names.has(sameName(name))) names.set(sameName(name), {id: person.id, name})
	}
	return [...names.values()]
}

// How many of those joining are drawn before the rest are a number: `places`
// circles, the last of them the number. Never a "+1": the one more is drawn
// in the number's place.
export function facesShown(joining: number, places: number): {faces: number; more: number} {
	if (joining <= places) return {faces: joining, more: 0}
	return {faces: places - 1, more: joining - (places - 1)}
}
