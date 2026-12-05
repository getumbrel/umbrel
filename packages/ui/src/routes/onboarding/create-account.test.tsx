// @vitest-environment jsdom

import {QueryClient, QueryClientProvider} from '@tanstack/react-query'
import {TRPCClientError, type TRPCLink} from '@trpc/client'
import {observable} from '@trpc/server/observable'
import {act, type PropsWithChildren} from 'react'
import {createRoot, type Root} from 'react-dom/client'
import {afterEach, beforeEach, expect, test, vi} from 'vitest'

import {trpcReact} from '@/trpc/trpc'

import type {AppRouter} from '../../../../umbreld/source/modules/server/trpc/common'
import CreateAccount from './create-account'

const {navigate, signUpWithToken} = vi.hoisted(() => ({navigate: vi.fn(), signUpWithToken: vi.fn()}))

vi.mock('@/trpc/trpc', async () => {
	const {createTRPCReact} = await import('@trpc/react-query')
	return {trpcReact: createTRPCReact()}
})
vi.mock('react-router-dom', () => ({useNavigate: () => navigate, useLocation: () => ({state: null})}))
vi.mock('react-i18next', () => ({useTranslation: () => ({t: (key: string) => key})}))
vi.mock('@/utils/i18n', () => ({t: (key: string) => key}))
vi.mock('@/modules/auth/use-auth', () => ({useAuth: () => ({signUpWithToken})}))
vi.mock('@/hooks/use-language', () => ({useLanguage: () => ['en']}))
vi.mock('@/layouts/bare/shared', () => ({
	primaryButtonProps: {},
	formGroupClass: '',
	Layout: ({children}: PropsWithChildren) => <div>{children}</div>,
}))
vi.mock('@/routes/onboarding/onboarding-footer', () => ({OnboardingAction: {}, OnboardingFooter: () => null}))
// Keep account validation, device identity, the checkbox and RPC calls real. These
// presentational fields expose the same value/onValueChange contract as the inputs.
vi.mock('@/components/ui/input', () => ({
	Input: ({value, onValueChange}: {value: string; onValueChange: (value: string) => void}) => (
		<input aria-label='name' value={value} onChange={(event) => onValueChange(event.target.value)} />
	),
	PasswordInput: ({
		label,
		value,
		onValueChange,
	}: {
		label: string
		value: string
		onValueChange: (value: string) => void
	}) => (
		<input aria-label={label} type='password' value={value} onChange={(event) => onValueChange(event.target.value)} />
	),
	AnimatedInputError: ({children}: PropsWithChildren) => <div>{children}</div>,
}))
vi.mock('motion/react', () => ({
	AnimatePresence: ({children}: PropsWithChildren) => children,
	motion: {div: ({children}: PropsWithChildren) => <div>{children}</div>},
}))
;(globalThis as {IS_REACT_ACT_ENVIRONMENT?: boolean}).IS_REACT_ACT_ENVIRONMENT = true

let container: HTMLDivElement
let root: Root
let cache: QueryClient
let productName: string
let identityOffline: boolean
let inventoryOffline: boolean
let drives: {id: string; type: 'ssd' | 'hdd'; isSystemDrive: boolean}[]
let calls: {path: string; input: unknown}[]

beforeEach(() => {
	vi.useFakeTimers()
	vi.clearAllMocks()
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
	cache = new QueryClient({defaultOptions: {queries: {retry: false}, mutations: {retry: false}}})
	productName = 'Surface Laptop 4'
	identityOffline = false
	inventoryOffline = false
	drives = [{id: 'WINDOWS_NVME', type: 'ssd', isSystemDrive: false}]
	calls = []
})

afterEach(() => {
	act(() => root.unmount())
	container.remove()
	cache.clear()
	vi.unstubAllGlobals()
	vi.useRealTimers()
})

async function settle() {
	await act(async () => {
		await vi.advanceTimersByTimeAsync(100)
	})
}

async function mount() {
	const link: TRPCLink<AppRouter> =
		() =>
		({op}) =>
			observable((observer) => {
				calls.push({path: op.path, input: op.input})
				if (
					(op.path === 'systemNg.device.getIdentity' && identityOffline) ||
					(op.path === 'hardware.internalStorage.getDevices' && inventoryOffline)
				) {
					observer.error(TRPCClientError.from(new Error('offline')))
					return
				}
				const responses: Record<string, unknown> = {
					'system.version': {name: '2.0.1'},
					'systemNg.device.getIdentity': {productName},
					'hardware.internalStorage.getDevices': drives,
					'files.externalDevices': [],
					'user.register': true,
					'user.login': 'test-session-token',
				}
				observer.next({result: {data: responses[op.path]}})
				observer.complete()
			})
	const client = trpcReact.createClient({links: [link]})
	await act(async () =>
		root.render(
			<trpcReact.Provider client={client} queryClient={cache}>
				<QueryClientProvider client={cache}>
					<CreateAccount />
				</QueryClientProvider>
			</trpcReact.Provider>,
		),
	)
	await settle()
}

function fill(label: string, value: string) {
	const input = container.querySelector<HTMLInputElement>(`input[aria-label="${label}"]`)!
	act(() => {
		Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value)
		input.dispatchEvent(new Event('input', {bubbles: true}))
	})
}

async function submit() {
	fill('name', 'Test User')
	fill('onboarding.create-account.password.input-label', 'test-only-password')
	fill('onboarding.create-account.confirm-password.input-label', 'test-only-password')
	act(() => container.querySelector('form')!.dispatchEvent(new Event('submit', {bubbles: true, cancelable: true})))
	await settle()
}

function chooseBootDriveOnly() {
	act(() => container.querySelector<HTMLButtonElement>('#use-boot-drive-only')!.click())
}

test('boot-drive-only registers and signs in without requesting storage configuration', async () => {
	await mount()
	chooseBootDriveOnly()
	expect(container.querySelector('#use-boot-drive-only')!.getAttribute('aria-checked')).toBe('true')
	await submit()
	expect(calls.filter(({path}) => path === 'user.register')).toEqual([
		{path: 'user.register', input: {name: 'Test User', password: 'test-only-password', language: 'en'}},
	])
	expect(signUpWithToken).toHaveBeenCalledWith('test-session-token', '/onboarding/account-created')
	expect(navigate).not.toHaveBeenCalled()
})

test.each(['ssd', 'hdd'] as const)('the existing %s storage flow remains the default', async (type) => {
	drives = [{id: 'EXISTING_DATA', type, isSystemDrive: false}]
	await mount()
	expect(container.querySelector('#use-boot-drive-only')!.getAttribute('aria-checked')).toBe('false')
	await submit()
	expect(navigate).toHaveBeenCalledWith(`/onboarding/${type}-raid`, expect.anything())
	expect(calls.some(({path}) => path === 'user.register')).toBe(false)
})

test('unchecking boot-drive-only restores storage onboarding', async () => {
	await mount()
	chooseBootDriveOnly()
	chooseBootDriveOnly()
	await submit()
	expect(navigate).toHaveBeenCalledWith('/onboarding/ssd-raid', expect.anything())
	expect(calls.some(({path}) => path === 'user.register')).toBe(false)
})

test('a fresh Pro identity cannot take the generic boot-drive-only path', async () => {
	await mount()
	chooseBootDriveOnly()
	productName = 'Umbrel Pro'
	await submit()
	expect(navigate).toHaveBeenCalledWith('/onboarding/raid', expect.anything())
	expect(calls.some(({path}) => path === 'user.register')).toBe(false)
})

test.each(['Umbrel Pro', 'Umbrel Home', 'Raspberry Pi 5'])('%s does not offer the generic option', async (name) => {
	productName = name
	await mount()
	expect(container.querySelector('#use-boot-drive-only')).toBeNull()
})

test('boot-drive-only still refuses to register when fresh identity cannot be checked', async () => {
	await mount()
	chooseBootDriveOnly()
	identityOffline = true
	await submit()
	expect(calls.some(({path}) => path === 'user.register')).toBe(false)
	expect(container.textContent).toContain('storage-status.check-failed')
})

test('normal storage setup still fails closed when inventory cannot be checked', async () => {
	await mount()
	inventoryOffline = true
	await submit()
	expect(calls.some(({path}) => path === 'user.register')).toBe(false)
	expect(navigate).not.toHaveBeenCalled()
	expect(container.textContent).toContain('storage-status.check-failed')
})
