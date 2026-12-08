// @vitest-environment jsdom
import {act} from 'react'
import {createRoot} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, test, vi} from 'vitest'

import {PersonName} from '@/features/photos/components/people/person-name'

type Listed = {id: string; name?: string; count: number}

// Everyone there is, and whether they have been listed yet
const library = vi.hoisted(() => ({
	people: [] as Array<{id: string; name?: string; count: number}>,
	isLoading: false,
	isError: false,
	fetch: vi.fn(),
	rename: vi.fn(),
	merge: vi.fn(),
	confirm: vi.fn(),
}))

vi.mock('react-i18next', () => ({
	useTranslation: () => ({
		t: (key: string, options?: {name?: string}) => [key, options?.name].filter(Boolean).join(' '),
		i18n: {language: 'en', dir: () => 'ltr'},
	}),
}))
vi.mock('@/trpc/trpc', () => ({
	trpcReact: {
		useUtils: () => ({
			photos: {people: {list: {getData: () => library.people, prefetch: vi.fn(), fetch: library.fetch}}},
		}),
	},
}))
vi.mock('@/features/photos/hooks/use-people', () => ({
	usePeople: () => ({
		people: library.isLoading ? [] : library.people,
		isLoading: library.isLoading,
		isError: library.isError,
	}),
	usePeopleActions: () => ({renamePerson: library.rename, mergePeople: library.merge}),
	findNamesake: (people: Listed[], name: string, id: string) =>
		people.find((other) => other.id !== id && other.name?.toLocaleLowerCase() === name.trim().toLocaleLowerCase()),
}))
vi.mock('@/features/photos/components/people/merge-confirm', () => ({confirmMerge: library.confirm}))
vi.mock('@/features/photos/components/people/merge-flight', () => ({
	startMergeFlight: vi.fn(),
	failMergeFlight: vi.fn(),
}))
vi.mock('@/features/photos/components/people/person-avatar', () => ({PersonAvatar: () => null}))
vi.mock('@/features/photos/components/people/person-faces', () => ({usePrefetchPersonFaces: () => () => {}}))
vi.mock('@/components/ui/toast', () => ({toast: {error: vi.fn()}}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const anna = {id: 'anna', name: 'Anna', count: 9}
const stranger = {id: 'stranger', count: 4}

describe('naming a person', () => {
	let container: HTMLDivElement
	let root: ReturnType<typeof createRoot>
	beforeEach(() => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				observe() {}
				unobserve() {}
				disconnect() {}
			},
		)
		library.people = [anna, stranger]
		library.isLoading = false
		library.isError = false
		library.fetch.mockReset()
		library.rename.mockReset().mockResolvedValue(undefined)
		library.merge.mockReset().mockResolvedValue(undefined)
		library.confirm.mockReset()
		container = document.createElement('div')
		document.body.appendChild(container)
		root = createRoot(container)
	})
	afterEach(async () => {
		await act(async () => root.unmount())
		container.remove()
		vi.unstubAllGlobals()
	})

	const edit = async (person: Listed) => {
		await act(async () => root.render(<PersonName person={person} />))
		await act(async () => container.querySelector('button')!.click())
		return container.querySelector('input')!
	}
	const field = () => container.querySelector('input')
	const type = (input: HTMLInputElement, text: string) =>
		act(async () => {
			Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text)
			input.dispatchEvent(new Event('input', {bubbles: true}))
		})
	const press = (input: HTMLInputElement, key: string) =>
		act(async () => void input.dispatchEvent(new KeyboardEvent('keydown', {key, bubbles: true, cancelable: true})))

	test('a new name is given on Enter, with nothing asked', async () => {
		const input = await edit(stranger)
		await type(input, 'Zed')
		await press(input, 'Enter')
		expect(library.rename).toHaveBeenCalledWith({id: 'stranger', name: 'Zed'})
		expect(library.confirm).not.toHaveBeenCalled()
		expect(field()).toBeNull()
	})

	test('a name someone has is asked about on Enter, however fast it was typed', async () => {
		library.confirm.mockReturnValue(new Promise(() => {}))
		const input = await edit(stranger)
		await type(input, 'anna')
		// (No waiting for the offer under the field)
		await press(input, 'Enter')
		expect(library.confirm).toHaveBeenCalledWith({people: [stranger, anna], into: 'anna'})
		expect(library.rename).not.toHaveBeenCalled()
		expect(library.merge).not.toHaveBeenCalled()
		// The field stays behind the question, taking no more
		expect(field()?.readOnly).toBe(true)
	})

	test('answered no, the name is still there to go on with', async () => {
		library.confirm.mockResolvedValue(null)
		const input = await edit(stranger)
		await type(input, 'Anna')
		await press(input, 'Enter')
		expect(field()?.value).toBe('Anna')
		expect(field()?.readOnly).toBe(false)
		expect(library.rename).not.toHaveBeenCalled()
		expect(library.merge).not.toHaveBeenCalled()
	})

	test('answered yes, they are merged into the one who had the name', async () => {
		library.confirm.mockResolvedValue('anna')
		const input = await edit(stranger)
		await type(input, 'Anna')
		await press(input, 'Enter')
		expect(library.merge).toHaveBeenCalledWith({into: 'anna', ids: ['stranger']})
		expect(library.rename).not.toHaveBeenCalled()
		expect(field()).toBeNull()
	})

	test('a namesake kept separate is not asked about again when their name is left as it is', async () => {
		const other = {id: 'other', name: 'Anna', count: 2}
		library.people = [anna, other]
		const input = await edit(other)
		await press(input, 'Enter')
		expect(library.confirm).not.toHaveBeenCalled()
		expect(library.rename).not.toHaveBeenCalled()
		expect(field()).toBeNull()
	})

	test('before everyone is listed, Enter waits to hear who there is and then asks', async () => {
		library.isLoading = true
		let listed!: (people: Listed[]) => void
		library.fetch.mockReturnValue(new Promise((resolve) => (listed = resolve)))
		library.confirm.mockReturnValue(new Promise(() => {}))
		const input = await edit(stranger)
		await type(input, 'Anna')
		await press(input, 'Enter')
		expect(library.rename).not.toHaveBeenCalled()
		expect(library.confirm).not.toHaveBeenCalled()
		await act(async () => listed([anna, stranger]))
		expect(library.confirm).toHaveBeenCalledWith({people: [stranger, anna], into: 'anna'})
		expect(library.rename).not.toHaveBeenCalled()
	})

	test('Escape while it waits gives no name and asks nothing', async () => {
		library.isLoading = true
		let listed!: (people: Listed[]) => void
		library.fetch.mockReturnValue(new Promise((resolve) => (listed = resolve)))
		const input = await edit(stranger)
		await type(input, 'Anna')
		await press(input, 'Enter')
		await press(input, 'Escape')
		expect(field()).toBeNull()
		await act(async () => listed([anna, stranger]))
		expect(library.confirm).not.toHaveBeenCalled()
		expect(library.rename).not.toHaveBeenCalled()
	})

	test('where everyone cannot be listed, no name is given', async () => {
		library.isLoading = true
		library.fetch.mockRejectedValue(new Error('offline'))
		const input = await edit(stranger)
		await type(input, 'Anna')
		await press(input, 'Enter')
		expect(library.rename).not.toHaveBeenCalled()
		expect(library.confirm).not.toHaveBeenCalled()
		expect(field()?.value).toBe('Anna')
	})
})
