// @vitest-environment jsdom

import {act} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, describe, expect, it, vi} from 'vitest'

import {useFilesOperations} from '@/features/files/hooks/use-files-operations'
import {useFilesStore} from '@/features/files/store/use-files-store'
import type {FileSystemItem} from '@/features/files/types'
import {authorizedHttpUrl} from '@/modules/auth/http-auth'

const mocks = vi.hoisted(() => ({
	isReadOnly: false,
	pathOperations: vi.fn(),
	rename: vi.fn(),
	move: vi.fn(),
	copy: vi.fn(),
	unarchive: vi.fn(),
	archive: vi.fn(),
	trash: vi.fn(),
	restore: vi.fn(),
	deleteMany: vi.fn(),
	emptyTrash: vi.fn(),
	toastError: vi.fn(),
	enqueueServer: vi.fn(),
}))

vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
vi.mock('@/components/ui/toast', () => ({toast: {error: mocks.toastError}}))
vi.mock('@/features/files/providers/files-capabilities-context', () => ({
	useIsFilesReadOnly: () => mocks.isReadOnly,
}))
vi.mock('@/features/files/utils/error-messages', () => ({getFilesErrorMessage: (message: string) => message}))
vi.mock('@/modules/auth/http-auth', () => ({authorizedHttpUrl: vi.fn()}))
vi.mock('@/providers/confirmation', () => ({useConfirmation: () => vi.fn()}))
// Copies and moves are batches in the transfer queue, not direct mutations
vi.mock('@/features/files/transfers/transfers', () => ({transfers: {enqueueServer: mocks.enqueueServer}}))
vi.mock('@/trpc/trpc', () => {
	const mutation = (mutateAsync: ReturnType<typeof vi.fn>) => ({useMutation: () => ({mutateAsync})})
	const invalidate = vi.fn()
	return {
		trpcReact: {
			useUtils: () => ({
				files: {
					pathOperations: {fetch: mocks.pathOperations},
					list: {fetch: vi.fn(), invalidate},
					recents: {invalidate},
					favorites: {invalidate},
					shares: {invalidate},
				},
				search: {query: {invalidate}},
			}),
			files: {
				rename: mutation(mocks.rename),
				move: mutation(mocks.move),
				copy: mutation(mocks.copy),
				unarchive: mutation(mocks.unarchive),
				archive: mutation(mocks.archive),
				trash: mutation(mocks.trash),
				restore: mutation(mocks.restore),
				deleteMany: mutation(mocks.deleteMany),
				emptyTrash: mutation(mocks.emptyTrash),
			},
		},
	}
})
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const item = (operations: FileSystemItem['operations']): FileSystemItem => ({
	name: 'report.txt',
	path: '/Home/report.txt',
	type: 'text/plain',
	size: 1,
	modified: 0,
	operations,
})

let actions!: ReturnType<typeof useFilesOperations>
let root!: Root

function Harness() {
	actions = useFilesOperations()
	return null
}

beforeEach(() => {
	mocks.isReadOnly = false
	mocks.pathOperations.mockResolvedValue(['writable'])
	mocks.deleteMany.mockResolvedValue([])
	useFilesStore.setState({
		selectedItems: [],
		draggedItems: [],
		clipboardItems: [],
		clipboardMode: null,
		clipboardPasted: false,
		incomingItems: [],
		pendingPaths: new Map(),
	})
	const container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
	act(() => root.render(<Harness />))
})

afterEach(() => {
	act(() => root.unmount())
	document.body.replaceChildren()
	vi.clearAllMocks()
})

describe('Files command capabilities', () => {
	it('selects the optimistic rename and restores the source if it fails', async () => {
		const source = item(['rename'])
		let rejectRename!: (error: Error) => void
		mocks.rename.mockReturnValueOnce(new Promise((_, reject) => (rejectRename = reject)))
		let renamePromise!: Promise<void>

		await act(async () => {
			renamePromise = actions.renameItem({item: source, newName: 'renamed.txt'})
		})
		const pending = useFilesStore.getState()
		expect(pending.selectedItems[0]).toBe(pending.incomingItems[0])
		expect(pending.incomingItems[0]).toMatchObject({path: '/Home/renamed.txt', renamedFrom: source.path})
		expect(pending.pendingPaths.get(source.path)).toBe('removing')

		await act(async () => {
			rejectRename(new Error('Rename failed'))
			await renamePromise
		})
		const restored = useFilesStore.getState()
		expect(restored.selectedItems).toEqual([source])
		expect(restored.incomingItems).toEqual([])
		expect(restored.pendingPaths.has(source.path)).toBe(false)
	})

	it('does not paste into a destination without writable capability', async () => {
		act(() => useFilesStore.setState({clipboardItems: [item(['copy'])], clipboardMode: 'copy'}))
		mocks.pathOperations.mockResolvedValue(['copy'])

		await act(() => actions.pasteItemsFromClipboard({toDirectory: '/Home/Cloud'}))

		expect(mocks.pathOperations).toHaveBeenCalledWith({path: '/Home/Cloud'})
		expect(mocks.enqueueServer).not.toHaveBeenCalled()
		// Nothing was pasted, so it is still on offer
		expect(useFilesStore.getState().clipboardPasted).toBe(false)
	})

	it('keeps a pasted copy on the clipboard, and stops offering it', async () => {
		const copied = [item(['copy'])]
		act(() => useFilesStore.setState({clipboardItems: copied, clipboardMode: 'copy'}))

		await act(() => actions.pasteItemsFromClipboard({toDirectory: '/Home/Documents'}))

		expect(mocks.enqueueServer).toHaveBeenCalledWith('copy', copied, '/Home/Documents')
		expect(useFilesStore.getState()).toMatchObject({
			clipboardItems: copied,
			clipboardMode: 'copy',
			clipboardPasted: true,
		})

		// ...and can be pasted a second time
		await act(() => actions.pasteItemsFromClipboard({toDirectory: '/Home/Downloads'}))
		expect(mocks.enqueueServer).toHaveBeenLastCalledWith('copy', copied, '/Home/Downloads')

		// Copying again puts it back on offer
		act(() => {
			useFilesStore.setState({selectedItems: copied})
			useFilesStore.getState().copyItemsToClipboard()
		})
		expect(useFilesStore.getState().clipboardPasted).toBe(false)
	})

	it('lets go of what was cut once it is pasted', async () => {
		const cut = [item(['move'])]
		act(() => useFilesStore.setState({clipboardItems: cut, clipboardMode: 'cut'}))

		await act(() => actions.pasteItemsFromClipboard({toDirectory: '/Home/Documents'}))

		expect(mocks.enqueueServer).toHaveBeenCalledWith('move', cut, '/Home/Documents')
		expect(useFilesStore.getState()).toMatchObject({clipboardItems: [], clipboardMode: null})
	})

	it('leaves alone what was copied while a paste was being checked', async () => {
		let resolveOperations!: (operations: string[]) => void
		mocks.pathOperations.mockReturnValue(new Promise((resolve) => (resolveOperations = resolve)))
		act(() => useFilesStore.setState({clipboardItems: [item(['copy'])], clipboardMode: 'copy'}))

		let paste!: Promise<void>
		await act(async () => {
			paste = actions.pasteItemsFromClipboard({toDirectory: '/Home/Documents'})
		})
		const newer = [item(['copy'])]
		act(() => useFilesStore.setState({clipboardItems: newer, clipboardMode: 'copy'}))
		await act(async () => {
			resolveOperations(['writable'])
			await paste
		})

		expect(useFilesStore.getState()).toMatchObject({clipboardItems: newer, clipboardPasted: false})
	})

	it('rejects dragged items that lack the move capability explicitly', async () => {
		act(() => useFilesStore.setState({draggedItems: [item(['copy'])]}))

		await act(() => actions.moveDraggedItems({toDirectory: '/Home/Documents'}))

		expect(mocks.pathOperations).not.toHaveBeenCalled()
		expect(mocks.enqueueServer).not.toHaveBeenCalled()
		expect(mocks.toastError).toHaveBeenCalledWith('files-error.move', {area: 'files'})
		expect(useFilesStore.getState().draggedItems).toEqual([])
	})

	it('holds dragged items until destination writability resolves', async () => {
		let resolveOperations!: (operations: string[]) => void
		mocks.pathOperations.mockReturnValue(
			new Promise((resolve) => {
				resolveOperations = resolve
			}),
		)
		act(() => useFilesStore.setState({draggedItems: [item(['move'])]}))

		let movePromise!: ReturnType<typeof actions.moveDraggedItems>
		act(() => {
			movePromise = actions.moveDraggedItems({toDirectory: '/Home/Documents'})
		})
		expect(useFilesStore.getState().draggedItems).toHaveLength(1)
		expect(mocks.enqueueServer).not.toHaveBeenCalled()

		resolveOperations(['writable'])
		await act(() => movePromise)

		expect(mocks.enqueueServer).toHaveBeenCalledWith('move', [item(['move'])], '/Home/Documents')
		expect(useFilesStore.getState().draggedItems).toEqual([])
	})

	it('blocks mutations centrally in embedded read-only mode', async () => {
		mocks.isReadOnly = true
		act(() => root.render(<Harness />))
		const source = item(['rename', 'copy', 'move'])

		await act(async () => {
			await actions.renameItem({item: source, newName: 'renamed.txt'})
			await actions.copyItems({sourceItems: [source], toDirectory: '/Home/Documents'})
			await actions.emptyTrash()
		})

		expect(mocks.pathOperations).not.toHaveBeenCalled()
		expect(mocks.rename).not.toHaveBeenCalled()
		expect(mocks.enqueueServer).not.toHaveBeenCalled()
		expect(mocks.emptyTrash).not.toHaveBeenCalled()
	})

	it('moves only items outside the destination in a mixed-directory drag', async () => {
		const alreadyThere = item(['move'])
		const otherSource = {...alreadyThere, name: 'other.txt', path: '/Home/Other/other.txt'}
		act(() => useFilesStore.setState({draggedItems: [alreadyThere, otherSource]}))

		await act(() => actions.moveDraggedItems({toDirectory: '/Home'}))

		expect(mocks.enqueueServer).toHaveBeenCalledWith('move', [otherSource], '/Home')
		expect(mocks.toastError).not.toHaveBeenCalled()
		expect(useFilesStore.getState().draggedItems).toEqual([])
	})

	it('permanently deletes the selection in one batch', async () => {
		const secondItem = {...item(['delete']), name: 'notes.txt', path: '/Trash/notes.txt'}
		act(() =>
			useFilesStore.setState({
				selectedItems: [{...item(['delete']), path: '/Trash/report.txt'}, secondItem],
			}),
		)

		await act(() => actions.deleteSelectedItems())

		expect(mocks.deleteMany).toHaveBeenCalledOnce()
		expect(mocks.deleteMany).toHaveBeenCalledWith({
			paths: ['/Trash/report.txt', '/Trash/notes.txt'],
		})
	})
	it('trashes a large selection a few requests at a time, and says why once however many fail', async () => {
		const items = Array.from({length: 100}, (_, index) => ({
			...item(['trash']),
			name: `file-${index}.txt`,
			path: `/Home/file-${index}.txt`,
		}))
		let onTheirWay = 0
		let mostAtOnce = 0
		const settle: (() => void)[] = []
		mocks.trash.mockImplementation(
			({path}: {path: string}) =>
				new Promise<void>((resolve, reject) => {
					mostAtOnce = Math.max(mostAtOnce, ++onTheirWay)
					settle.push(() => {
						onTheirWay--
						// One in ten can't be trashed
						if (path.endsWith('7.txt')) reject(new Error('Permission denied'))
						else resolve()
					})
				}),
		)
		act(() => useFilesStore.setState({selectedItems: items}))

		await act(() => actions.trashSelectedItems())
		// They leave the listing at once, and the selection with them
		expect(useFilesStore.getState().pendingPaths.size).toBe(100)
		expect(useFilesStore.getState().selectedItems).toEqual([])
		expect(mocks.trash).toHaveBeenCalledTimes(16)

		while (settle.length > 0) {
			await act(async () => {
				settle.shift()!()
				await new Promise((resolve) => setTimeout(resolve, 0))
			})
		}
		expect(mocks.trash).toHaveBeenCalledTimes(100)
		expect(mostAtOnce).toBe(16)
		// The ten that failed are back in the listing, and it is said once
		const stillLeaving = [...useFilesStore.getState().pendingPaths.keys()]
		expect(stillLeaving).toHaveLength(90)
		expect(stillLeaving.some((path) => path.endsWith('7.txt'))).toBe(false)
		expect(mocks.toastError).toHaveBeenCalledTimes(1)
		expect(mocks.toastError).toHaveBeenCalledWith('files-error.trash', {area: 'files'})
	})

	it('downloads the folder itself when a selection too long to name is all of it, and says so when it is not', async () => {
		const click = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
		vi.mocked(authorizedHttpUrl).mockImplementation(async (url) => url)
		const many = Array.from({length: 2000}, (_, index) => ({
			...item(['copy']),
			name: `file-${index}.txt`,
			path: `/Home/Big/file-${index}.txt`,
		}))

		// A few items are named one by one, whatever folder they fill
		act(() => useFilesStore.setState({selectedItems: many.slice(0, 2)}))
		await act(() => actions.downloadSelectedItems({wholeFolder: '/Home/Big'}))
		expect(authorizedHttpUrl).toHaveBeenLastCalledWith(
			'/api/files/download?path=%2FHome%2FBig%2Ffile-0.txt&path=%2FHome%2FBig%2Ffile-1.txt',
		)

		// All 2,000 would not fit in the address: the folder stands in for them
		act(() => useFilesStore.setState({selectedItems: many}))
		await act(() => actions.downloadSelectedItems({wholeFolder: '/Home/Big'}))
		expect(authorizedHttpUrl).toHaveBeenLastCalledWith('/api/files/download?path=%2FHome%2FBig')
		expect(click).toHaveBeenCalledTimes(2)

		// Most of a folder is neither: nothing is asked of the server
		act(() => useFilesStore.setState({selectedItems: many.slice(0, 1500)}))
		await act(() => actions.downloadSelectedItems())
		expect(authorizedHttpUrl).toHaveBeenCalledTimes(2)
		expect(click).toHaveBeenCalledTimes(2)
		expect(mocks.toastError).toHaveBeenCalledWith('files-error.download-too-many', {area: 'files'})
		click.mockRestore()
	})
})
