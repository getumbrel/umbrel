import {useRef} from 'react'
import {useTranslation} from 'react-i18next'

import {StoragePage, StorageReadError} from '@/features/storage/components/storage-page'
import {OnboardingPage} from '@/layouts/bare/onboarding-page'
import {GateLoading} from '@/modules/auth/gate-loading'
import {trpcReact} from '@/trpc/trpc'

import {RedirectRaidError} from './redirects'

// Checks if RAID mount failed during boot.
// If mount failed, we redirect to the raid error screen.
export function EnsureNoRaidMountFailure({children}: {children?: React.ReactNode}) {
	const {t} = useTranslation()
	const mountFailureQ = trpcReact.hardware.raid.checkRaidMountFailure.useQuery(undefined, {
		retry: 2,
		retryDelay: 1000,
		// Keep trying after the initial retries, without interrupting an established page.
		refetchInterval: (query) => (query.state.status === 'error' && query.state.data === undefined ? 5000 : false),
	})

	// A check with no answer yet goes back to pending each time it's tried again,
	// so the last error is kept: the card stays up while it retries, rather than
	// blinking away to the loading gate every few seconds
	const lastErrorRef = useRef<string | undefined>(undefined)
	if (mountFailureQ.error) lastErrorRef.current = mountFailureQ.error.message
	const hasFailed = mountFailureQ.data === undefined && mountFailureQ.errorUpdateCount > 0

	// Still loading - show spinner
	if (mountFailureQ.isLoading && !hasFailed) {
		return <GateLoading />
	}

	// Block an unknown mount state, but preserve the page when a background check fails.
	if (hasFailed) {
		return (
			<OnboardingPage>
				<StoragePage>
					<StorageReadError
						message={t('storage-status.connection-unavailable')}
						onRetry={() => {
							void mountFailureQ.refetch()
						}}
						retrying={mountFailureQ.isFetching}
						detail={mountFailureQ.error?.message ?? lastErrorRef.current}
					/>
				</StoragePage>
			</OnboardingPage>
		)
	}

	// Mount failed - redirect to raid error screen
	if (mountFailureQ.data === true) {
		return <RedirectRaidError />
	}

	// Mount OK - render children
	return <>{children}</>
}
