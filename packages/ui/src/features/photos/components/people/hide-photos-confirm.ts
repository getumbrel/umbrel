import {useSyncExternalStore} from 'react'

import type {Person} from '@/features/photos/hooks/use-people'

// Hiding everything someone is in moves a lot of photos at once, some with
// other people in them, and goes on hiding what they are recognised in
// afterwards. Stopping brings all of it back. Either is asked first, with
// their face in the question (see HidePhotosDialog, which Photos keeps
// mounted). Whoever wants one asks here and is told yes or no.

export type HidePhotosQuestion = {
	person: Person
	// Whether their photos are to be hidden, or to stop being
	hide: boolean
}

type Asked = HidePhotosQuestion & {answer: (yes: boolean) => void}

let asked: Asked | null = null
const listeners = new Set<() => void>()
const tell = () => listeners.forEach((listener) => listener())
const subscribe = (listener: () => void) => {
	listeners.add(listener)
	return () => void listeners.delete(listener)
}

export function confirmHidePhotos(question: HidePhotosQuestion) {
	// One at a time: a question asked over another answers the first no
	asked?.answer(false)
	return new Promise<boolean>((resolve) => {
		asked = {...question, answer: resolve}
		tell()
	})
}

export function answerHidePhotos(question: HidePhotosQuestion, yes: boolean) {
	if (asked !== question) return
	const {answer} = asked
	asked = null
	answer(yes)
	tell()
}

// What is being asked, if anything is
export const useHidePhotosQuestion = (): HidePhotosQuestion | null => useSyncExternalStore(subscribe, () => asked)
