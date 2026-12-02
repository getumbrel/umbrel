import {useEffect} from 'react'
import {useTranslation} from 'react-i18next'

import {toast} from '@/components/ui/toast'
import {GateLoading} from '@/modules/auth/gate-loading'
import {trpcReact} from '@/trpc/trpc'

import {RedirectLogin, RedirectOnboarding} from './redirects'

export function EnsureUserDoesntExist({children}: {children?: React.ReactNode}) {
	return (
		<EnsureUser exists={false} otherwise={<RedirectLogin />}>
			{children}
		</EnsureUser>
	)
}

/** Don't show children unless logged in */
export function EnsureUserExists({children}: {children?: React.ReactNode}) {
	return (
		<EnsureUser exists otherwise={<RedirectOnboarding />}>
			{children}
		</EnsureUser>
	)
}

function EnsureUser({
	exists,
	otherwise,
	children,
}: {
	exists: boolean
	otherwise: React.ReactNode
	children?: React.ReactNode
}) {
	const {t} = useTranslation()
	const userExistsQ = trpcReact.user.exists.useQuery(undefined, {
		retry: false,
	})

	// Show toast on error
	useEffect(() => {
		if (userExistsQ.isError) {
			toast.error(t('auth.failed-to-check-if-user-exists'), {area: 'umbrelos'})
		}
	}, [userExistsQ.isError])

	const userExists = userExistsQ.data ?? false
	const wantsUserExists = exists

	if (userExistsQ.isLoading) {
		return <GateLoading />
	}

	if (userExists === wantsUserExists) {
		return children
	} else {
		return otherwise
	}
}
