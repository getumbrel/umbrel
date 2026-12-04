// @vitest-environment jsdom

import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import {useHidePhotos} from '@/features/photos/components/people/use-hide-photos'
import type {Person} from '@/features/photos/hooks/use-people'

const mocks = vi.hoisted(() => ({
	confirm: vi.fn(),
	setPhotosHidden: vi.fn(async () => 3),
	narrowedTo: undefined as string | undefined,
	setPerson: vi.fn(),
	lock: vi.fn(),
	error: vi.fn(),
}))

vi.mock('react-i18next', () => ({
	useTranslation: () => ({
		t: (key: string, values?: {name?: string}) => (values?.name === undefined ? key : `${key}:${values.name}`),
	}),
}))
vi.mock('@/features/photos/components/people/hide-photos-confirm', () => ({confirmHidePhotos: mocks.confirm}))
vi.mock('@/features/photos/components/hidden-context', () => ({
	usePhotosHidden: () => ({lock: mocks.lock, person: mocks.narrowedTo, setPerson: mocks.setPerson}),
}))
vi.mock('@/features/photos/hooks/use-people', () => ({
	usePeopleActions: () => ({setPhotosHidden: mocks.setPhotosHidden}),
}))
vi.mock('@/components/ui/toast', () => ({toast: {error: mocks.error}}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const anna = {id: 'anna', name: 'Anna'} as Person
const someone = {id: 'someone'} as Person
let actions: ReturnType<typeof useHidePhotos>
let root: Root

function Probe() {
	actions = useHidePhotos()
	return null
}
const render = () => act(() => root.render(<Probe />))

beforeEach(() => {
	root = createRoot(document.createElement('div'))
	render()
})
afterEach(() => {
	act(() => root.unmount())
	vi.clearAllMocks()
	mocks.narrowedTo = undefined
})

test('asks before hiding a person’s photos', async () => {
	mocks.confirm.mockResolvedValueOnce(false)
	expect(await actions.hidePhotos(anna)).toBe(false)
	expect(mocks.confirm).toHaveBeenCalledWith({person: anna, hide: true})
	expect(mocks.setPhotosHidden).not.toHaveBeenCalled()

	mocks.confirm.mockResolvedValueOnce(true)
	expect(await actions.hidePhotos(anna)).toBe(true)
	expect(mocks.setPhotosHidden).toHaveBeenCalledWith({ids: ['anna'], hidden: true})
	// (Done says so by itself: a toast is for what went wrong)
	expect(mocks.error).not.toHaveBeenCalled()
})

test('gives Hidden back whole when the person it is narrowed to stops being hidden', async () => {
	mocks.narrowedTo = 'anna'
	render()
	mocks.confirm.mockResolvedValue(true)
	expect(await actions.stopHidingPhotos(someone)).toBe(true)
	expect(mocks.setPerson).not.toHaveBeenCalled()

	expect(await actions.stopHidingPhotos(anna)).toBe(true)
	expect(mocks.setPerson).toHaveBeenCalledWith(undefined)
	expect(mocks.setPhotosHidden).toHaveBeenLastCalledWith({ids: ['anna'], hidden: false})
})

test('locks Hidden when the server has', async () => {
	mocks.confirm.mockResolvedValue(true)
	mocks.setPhotosHidden.mockRejectedValueOnce(Object.assign(new Error('Hidden is locked'), {data: {code: 'FORBIDDEN'}}))
	expect(await actions.stopHidingPhotos(anna)).toBe(false)
	expect(mocks.lock).toHaveBeenCalledOnce()
	expect(mocks.error).not.toHaveBeenCalled()

	mocks.setPhotosHidden.mockRejectedValueOnce(new Error('offline'))
	expect(await actions.stopHidingPhotos(anna)).toBe(false)
	expect(mocks.lock).toHaveBeenCalledOnce()
	expect(mocks.error).toHaveBeenCalledOnce()
})
