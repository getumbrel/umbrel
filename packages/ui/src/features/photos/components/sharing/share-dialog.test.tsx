// @vitest-environment jsdom

import {act, type ReactNode} from 'react'
import {createRoot} from 'react-dom/client'
import {beforeEach, expect, test, vi} from 'vitest'

// The album share sheet stays mounted and shows whichever album the URL
// names, so what is asked of one album's switches must never reach another's

type SharedWith = 'all' | string[]
const picker: {sharedWith?: SharedWith; onChange?: (next: SharedWith) => void} = {}
const url = {id: 'x'}
const albums = [
	{id: 'x', ownerId: '0', name: 'X', sharedWith: ['a'], sharedWithEveryone: false},
	{id: 'y', ownerId: '0', name: 'Y', sharedWith: [], sharedWithEveryone: false},
]
const shareAlbum = vi.fn()
const unshareAlbum = vi.fn()

vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key, i18n: {language: 'en'}})}))
vi.mock('@/components/ui/dialog', () => {
	const Part = ({children}: {children?: ReactNode}) => <div>{children}</div>
	return {Dialog: Part, DialogContent: Part, DialogDescription: Part, DialogHeader: Part, DialogTitle: Part}
})
vi.mock('@/components/ui/toast', () => ({toast: {error: vi.fn()}}))
vi.mock('@/features/photos/components/listing/item-thumbnail', () => ({ItemThumbnail: () => null}))
vi.mock('@/features/photos/components/sources/source-icon', () => ({SourceIcon: () => null}))
vi.mock('@/features/photos/hooks/use-library', () => ({useAlbums: () => ({data: albums})}))
vi.mock('@/features/photos/hooks/use-photo-sources', () => ({usePhotoSources: () => ({sources: []})}))
vi.mock('@/trpc/trpc', () => ({trpcReact: {}}))
vi.mock('@/modules/auth/http-auth', () => ({dashboardAuthHeaders: () => ({})}))
// The switches themselves (useAsked) are the real ones
vi.mock('@/features/photos/hooks/use-sharing', async (actual) => ({
	...(await actual<typeof import('@/features/photos/hooks/use-sharing')>()),
	useMe: () => '0',
	useSharingActions: () => ({shareAlbum, unshareAlbum, setAlbumEveryone: vi.fn()}),
	useLibraryShares: () => ({sharedWith: [], change: () => {}}),
}))
vi.mock('@/hooks/use-query-params', () => ({
	useQueryParams: () => ({params: new URLSearchParams({'photos-share-album-id': url.id})}),
}))
vi.mock('@/utils/dialog', () => ({useDialogOpenProps: () => ({open: true, onOpenChange: () => {}})}))
vi.mock('@/modules/user-sharing', () => ({
	MemberSharePicker: (props: {sharedWith?: SharedWith; onChange: (next: SharedWith) => void}) => {
		picker.sharedWith = props.sharedWith
		picker.onChange = props.onChange
		return null
	},
}))
beforeEach(() => {
	;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true
	url.id = 'x'
	shareAlbum.mockReset()
	unshareAlbum.mockReset()
})

test('a change still being saved for one album is not shown on, or added to, the next album opened', async () => {
	const {ShareAlbumDialog} = await import('./share-dialog')
	// Sharing album X with b stays unsaved until it is let through
	let saved!: () => void
	shareAlbum.mockImplementationOnce(() => new Promise<void>((resolve) => (saved = resolve)))
	const root = createRoot(document.createElement('div'))
	act(() => root.render(<ShareAlbumDialog />))
	expect(picker.sharedWith).toStrictEqual(['a'])
	// (the change itself does not settle until it is saved)
	await act(async () => void picker.onChange!(['a', 'b']))
	expect(picker.sharedWith).toStrictEqual(['a', 'b'])
	expect(shareAlbum).toHaveBeenCalledWith({id: 'x', accountId: 'b'})

	// The sheet closes and opens for album Y while that is still on its way
	url.id = 'y'
	act(() => root.render(<ShareAlbumDialog />))
	expect(picker.sharedWith).toStrictEqual([])
	await act(async () => void picker.onChange!(['c']))
	await act(async () => saved())

	expect(shareAlbum.mock.calls.map(([input]) => input)).toStrictEqual([
		{id: 'x', accountId: 'b'},
		{id: 'y', accountId: 'c'},
	])
	expect(unshareAlbum).not.toHaveBeenCalled()
	act(() => root.unmount())
})
