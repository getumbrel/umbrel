import {useEffect} from 'react'
import {useTranslation} from 'react-i18next'
import {useLocation, useNavigate} from 'react-router-dom'

import {BareCoverMessage} from '@/components/ui/cover-message'
import {isAppPath} from '@/modules/auth/app-path'
import {resolveRedirectUrl} from '@/modules/auth/redirect-url'
import {hasBeenSignedIn} from '@/modules/auth/signed-in-page'
import {IS_DEV, sleep} from '@/utils/misc'

const SLEEP_TIME = IS_DEV ? 600 : 0

type Page = 'onboarding' | 'login' | 'home' | 'raid-error'

const pageToPath = (page: Page) => {
	switch (page) {
		case 'onboarding':
			return '/onboarding'
		case 'login':
			return '/login'
		case 'home':
			return '/'
		case 'raid-error':
			return '/raid-error'
	}
}

export function RedirectOnboarding() {
	const {t} = useTranslation()
	const location = useLocation()
	const navigate = useNavigate()

	const path = pageToPath('onboarding')
	const shouldRedirect = !location.pathname.startsWith(path)

	useEffect(() => {
		if (shouldRedirect) {
			sleep(SLEEP_TIME).then(() => navigate(path))
		}
	}, [shouldRedirect, navigate, path])

	if (!shouldRedirect) return null
	if (SLEEP_TIME === 0) return null
	return <BareCoverMessage>{t('redirect.to-onboarding')}</BareCoverMessage>
}

export function RedirectLogin() {
	const {t} = useTranslation()
	const location = useLocation()
	const navigate = useNavigate()

	const path = pageToPath('login')
	const shouldRedirect = !location.pathname.startsWith(path)
	// Snapshot the destination from the router location at render time — the
	// delayed navigation below must never re-read the URL after it has changed
	const search = redirect.createRedirectSearch(location)

	useEffect(() => {
		if (!shouldRedirect) return
		// Cancellable: StrictMode double-runs this effect, and an uncancelled
		// second navigation would fire after the first landed on /login,
		// snapshotting /login itself into ?redirect= and losing the destination
		let cancelled = false
		sleep(SLEEP_TIME).then(() => {
			if (cancelled) return
			// Signed out while this page was signed in (from another tab, say): it
			// goes by reloading, so nothing the session left in memory is still here
			// for whoever signs in next (see signed-in-page.ts)
			if (hasBeenSignedIn()) window.location.replace(path + search)
			else navigate({pathname: path, search})
		})
		return () => {
			cancelled = true
		}
	}, [shouldRedirect, navigate, path, search])

	if (!shouldRedirect) return null
	if (SLEEP_TIME === 0) return null
	return <BareCoverMessage>{t('redirect.to-login')}</BareCoverMessage>
}

export function RedirectHome() {
	const {t} = useTranslation()
	const location = useLocation()
	const navigate = useNavigate()

	const path = pageToPath('home')
	const shouldRedirect = location.pathname !== path
	const fromLogin = location.pathname.startsWith('/login')

	useEffect(() => {
		if (!shouldRedirect) return
		// From the login page, go where the login was asked for: signing in
		// without a reload navigates there itself, and this must agree with it
		// rather than send the page back Home. Read from the login page's own
		// location: by the time this runs a soft login may already have moved the
		// window's URL on. Only the app's own pages: anything else goes Home, as
		// it always did, rather than to the app's 404.
		const target = fromLogin ? redirect.getRedirectUrl(location.search) : undefined
		const to = target && isAppPath(target.pathname) ? target.pathname + target.search + target.hash : path
		// Cancelled when the page goes: a soft login has navigated already, and a
		// second navigation landing later would undo what happened meanwhile
		let cancelled = false
		sleep(SLEEP_TIME).then(() => {
			if (!cancelled) navigate(to, {replace: fromLogin})
		})
		return () => {
			cancelled = true
		}
	}, [shouldRedirect, fromLogin, location.search, navigate, path])

	if (!shouldRedirect) return null
	if (SLEEP_TIME === 0) return null
	return <BareCoverMessage>{t('redirect.to-home')}</BareCoverMessage>
}

export function RedirectRaidError() {
	const {t} = useTranslation()
	const location = useLocation()
	const navigate = useNavigate()

	const path = pageToPath('raid-error')
	const shouldRedirect = !location.pathname.startsWith(path)

	useEffect(() => {
		if (shouldRedirect) {
			sleep(SLEEP_TIME).then(() => navigate(path))
		}
	}, [shouldRedirect, navigate, path])

	if (!shouldRedirect) return null
	if (SLEEP_TIME === 0) return null
	return <BareCoverMessage>{t('redirect.to-raid-error')}</BareCoverMessage>
}

export const redirect = {
	/** Builds `?redirect=` from the router location that triggered the redirect */
	createRedirectSearch(location: {pathname: string; search: string}) {
		const target = location.pathname + location.search
		// '/' is already the post-login default (noise), /login would loop
		if (target === '/' || target.startsWith('/login')) return ''
		return `?redirect=${encodeURIComponent(target)}`
	},
	getRedirectUrl(search = window.location.search) {
		const target = new URLSearchParams(search).get('redirect') || '/'
		return resolveRedirectUrl(target, window.location.origin)
	},
}
