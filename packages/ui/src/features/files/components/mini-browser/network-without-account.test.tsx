// @vitest-environment jsdom
import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {TRPCClientError, type TRPCLink} from '@trpc/client'
import {observable} from '@trpc/server/observable'
import {act, type PropsWithChildren} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import type {FileSystemItem} from '@/features/files/types'
import {trpcReact} from '@/trpc/trpc'

import type {AppRouter} from '../../../../../../umbreld/source/modules/server/trpc/common'
import {MiniBrowser} from './index'

// The picker, its listings and the share configuration are real, down to a link that
// answers as umbreld does. Only presentation is stubbed.
vi.mock('@/trpc/trpc', async () => {
	const {createTRPCReact} = await import('@trpc/react-query')
	return {trpcReact: createTRPCReact()}
})
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
vi.mock('@/utils/i18n', () => ({t: (key: string) => key}))
vi.mock('@/hooks/use-is-mobile', () => ({useIsMobile: () => false, useIsSmallMobile: () => false}))
vi.mock('@/features/files/components/shared/file-item-icon', () => ({FileItemIcon: () => null}))
vi.mock('@/components/ui/toast', () => ({toast: {error: () => {}}}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

const HOST = '/Network/nas.local'
const SHARE = `${HOST}/Backups`
const BACKUP = `${SHARE}/Umbrel Backup.backup`
const folder = (path: string): FileSystemItem => ({
	path,
	name: path.split('/').pop()!,
	type: 'directory',
	size: 0,
	modified: 0,
	operations: [],
})
const folders: Record<string, FileSystemItem[]> = {
	'/Network': [folder(HOST)],
	[HOST]: [folder(SHARE)],
	[SHARE]: [folder(BACKUP)],
}

let container: HTMLDivElement
let root: Root
let cache: QueryClient
let accountExists: boolean
let signedIn: boolean
let asked: string[]
let onSelect = vi.fn<(path: string) => void>()

beforeEach(() => {
	vi.useFakeTimers()
	vi.stubGlobal(
		'ResizeObserver',
		class {
			observe() {}
			unobserve() {}
			disconnect() {}
		},
	)
	container = document.createElement('div')
	document.body.appendChild(container)
	root = createRoot(container)
	// The app's own defaults (see trpc/query-client.ts): a failed query is tried again
	cache = new QueryClient({defaultOptions: {queries: {staleTime: 60_000}}})
	accountExists = true
	signedIn = true
	asked = []
	onSelect = vi.fn()
})
afterEach(async () => {
	await act(async () => root.unmount())
	container.remove()
	cache.clear()
	vi.useRealTimers()
	vi.unstubAllGlobals()
})

const link: TRPCLink<AppRouter> =
	() =>
	({op}) =>
		observable((observer) => {
			asked.push(op.path)
			const answer = (data: unknown) => {
				observer.next({result: {data}})
				observer.complete()
			}
			const path = (op.input as {path?: string} | undefined)?.path ?? ''
			if (op.path === 'user.exists') answer(accountExists)
			// Refused without a session, as umbreld refuses any account's own procedure
			else if (op.path === 'user.get' && !signedIn) observer.error(TRPCClientError.from(new Error('Invalid token')))
			else if (op.path === 'user.get') answer({role: 'owner'})
			else if (op.path === 'files.viewPreferences') answer({view: 'list', sortBy: 'name', sortOrder: 'ascending'})
			else if (op.path === 'files.listNetworkShares')
				answer([{host: 'nas.local', share: 'Backups', mountPath: SHARE, isMounted: true}])
			else if (op.path === 'files.list')
				answer({...folder(path), files: folders[path] ?? [], totalFiles: folders[path]?.length ?? 0, hasMore: false})
			else observer.error(TRPCClientError.from(new Error(`Unexpected request: ${op.path}`)))
		})

// As the routes do, nothing renders until it is known whether an account exists
function OnceAccountIsKnown({children}: PropsWithChildren) {
	return trpcReact.user.exists.useQuery().data === undefined ? null : children
}

async function openPicker() {
	const client = trpcReact.createClient({links: [link]})
	await act(async () =>
		root.render(
			<trpcReact.Provider client={client} queryClient={cache}>
				<QueryClientProvider client={cache}>
					<OnceAccountIsKnown>
						<MiniBrowser
							open
							onOpenChange={() => {}}
							rootPath='/Network'
							selectionMode='folders'
							selectableFilter={(entry) => entry.name === 'Umbrel Backup.backup'}
							onSelect={onSelect}
						/>
					</OnceAccountIsKnown>
				</QueryClientProvider>
			</trpcReact.Provider>,
		),
	)
	await pass(100)
}

const pass = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)))
const row = (name: string) =>
	[...document.querySelectorAll<HTMLButtonElement>('button[aria-pressed]')].find(
		(button) => button.textContent === name,
	)
const open = async (name: string) => {
	await act(async () =>
		row(name)!.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowRight', bubbles: true, cancelable: true})),
	)
	await pass(100)
}
const click = (element: Element) => act(async () => (element as HTMLElement).click())
const select = () =>
	[...document.querySelectorAll('button')].find((button) => button.textContent === 'mini-browser.select')!

test('a backup on a network share can be reached before any account exists', async () => {
	// Restoring during onboarding: no account, so nobody is signed in
	accountExists = false
	signedIn = false
	await openPicker()

	// The device shows at once, and opens down to the backup
	expect(row('nas.local')).toBeDefined()
	await open('nas.local')
	expect(row('nas.local')!.getAttribute('aria-expanded')).toBe('true')
	await open('Backups')
	await click(row('Umbrel Backup.backup')!)
	await click(select())
	expect(onSelect).toHaveBeenCalledExactlyOnceWith(BACKUP)

	// Nobody is signed in to ask about, and the configuration is served without them
	expect(asked).not.toContain('user.get')
	expect(asked).toContain('files.listNetworkShares')
})

test('a signed-in owner reaches it the same way', async () => {
	await openPicker()

	await open('nas.local')
	await open('Backups')
	await click(row('Umbrel Backup.backup')!)
	await click(select())
	expect(onSelect).toHaveBeenCalledExactlyOnceWith(BACKUP)
})

test('folders stay open while a listing that failed to learn the role asks again', async () => {
	// The account can't be read (a session that just ended, say). Every folder that opens asks
	// again, which puts each listing back to waiting until the retries run out.
	signedIn = false
	await openPicker()
	await pass(10_000)
	expect(row('nas.local')).toBeDefined()

	await open('nas.local')
	expect(row('nas.local')!.getAttribute('aria-expanded')).toBe('true')

	await pass(10_000)
	expect(row('nas.local')!.getAttribute('aria-expanded')).toBe('true')
	expect(row('Backups')).toBeDefined()
})
