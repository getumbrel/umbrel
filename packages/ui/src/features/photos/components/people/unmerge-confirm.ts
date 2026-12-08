import {useSyncExternalStore} from 'react'

import type {Person} from '@/features/photos/hooks/use-people'

// Taking someone apart again (different people who were merged into one by
// mistake) loses their name and sends every face of theirs to be placed
// anew, so it is asked first, with their faces in the question (see
// UnmergeDialog, which Photos keeps mounted). Whoever wants it asks here and
// is told yes or no.

export type UnmergeQuestion = {person: Person}

type Asked = UnmergeQuestion & {answer: (yes: boolean) => void}

let asked: Asked | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

export function confirmUnmerge(question: UnmergeQuestion) {
	// One at a time: a question asked over another answers the first no
	asked?.answer(false)
	return new Promise<boolean>((resolve) => {
		asked = {...question, answer: resolve}
		tell()
	})
}

// (`null` for the question: whichever is being asked, if one is)
export function answerUnmerge(question: UnmergeQuestion | null, yes: boolean) {
	if (!asked || (question && asked !== question)) return
	const {answer} = asked
	asked = null
	answer(yes)
	tell()
}

// What is being asked, if anything is
export const useUnmergeQuestion = (): UnmergeQuestion | null => useSyncExternalStore(subscribe, () => asked)
