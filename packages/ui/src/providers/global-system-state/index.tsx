import {useQueryClient} from '@tanstack/react-query'
import {createContext, ReactNode, useContext, useEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {JSONTree} from 'react-json-tree'
import {usePreviousDistinct} from 'react-use'

import {ConnectionLostScreen} from '@/components/ui/connection-lost-screen'
import {Cover} from '@/components/ui/cover'
import {DebugOnlyBare} from '@/components/ui/debug-only'
import {toast} from '@/components/ui/toast'
import {useDocumentHidden} from '@/hooks/use-document-hidden'
import {usePrefixedLocalStorage} from '@/hooks/use-prefixed-local-storage'
import {GateLoading} from '@/modules/auth/gate-loading'
import {MigratingCover, useMigrate} from '@/providers/global-system-state/migrate'
import {RestartingCover, useRestart} from '@/providers/global-system-state/restart'
import {ShuttingDownCover, useShutdown} from '@/providers/global-system-state/shutdown'
import {releaseBootWallpaperUnlessClaimed} from '@/providers/wallpaper'
import {RouterError, RouterOutput, trpcReact} from '@/trpc/trpc'
import {MS_PER_SECOND} from '@/utils/date-time'
import {assertUnreachable} from '@/utils/misc'

import {ResettingCover, useReset} from './reset'
import {RestoreCover} from './restore'
import {UpdatingCover, useUpdate} from './update'

type SystemStatus = RouterOutput['system']['status']
type PowerActionStatus = Extract<SystemStatus, 'restarting' | 'shutting-down'>
type PowerAction = {status: PowerActionStatus; phase: 'pending' | 'accepted'}

const GlobalSystemStateContext = createContext<{
	shutdown: () => void
	restart: () => void
	update: (manifestHash?: string) => void
	migrate: () => void
	reset: (password: string) => void
	getError(): RouterError | null
	clearError(): void
	isPowerActionPending: boolean
	// We call this before triggering a custom restart flow (e.g., RAID setup) to prevent the error boundary
	// and the status covers from replacing the flow's own progress UI when the device goes down.
	// Unlike the normal restart flow, this does NOT trigger reload-on-running behavior.
	suppressErrors: () => void
} | null>(null)

export function GlobalSystemStateProvider({children}: {children: ReactNode}) {
	const {t} = useTranslation()
	const [triggered, setTriggered] = useState(false)
	const [powerAction, setPowerAction] = useState<PowerAction>()
	const [failure, setFailure] = useState(false)
	const [restoreFailure, setRestoreFailure] = useState(false)
	const [shouldReloadOnRunning, setShouldReloadOnRunning] = usePrefixedLocalStorage('should-reload-on-running', false)
	const [shutdownComplete, setShutdownComplete] = useState(false)
	const [routerError, setRouterError] = useState<RouterError | null>(null)
	// The local-storage mirror updates one render later, so guard against scheduling the reload twice.
	const reloadScheduled = useRef(false)
	// The planned reload after a restart or an update is about to run: the page
	// shows nothing new until it has (the wallpaper painted at load stays), so
	// Home doesn't come up for half a second only to come up again after it
	const [reloadPending, setReloadPending] = useState(false)
	// Separate flag for suppressing errors without triggering reload-on-running (e.g., RAID setup)
	const [errorsSuppressedOnly, setErrorsSuppressedOnly] = useState(false)

	// Start over fresh when any of the supported actions is triggered
	const onMutate = () => {
		setTriggered(true)
		setPowerAction(undefined)
		setErrorsSuppressedOnly(false)
		setFailure(false)
		setRestoreFailure(false)
		setShouldReloadOnRunning(false)
		setShutdownComplete(false)
		setRouterError(null)
	}

	// Intercept factory reset errors so the triggering component can handle them.
	// Password errors (UNAUTHORIZED, or TOO_MANY_REQUESTS after too many wrong
	// passwords) are shown in the form field.
	// System errors (e.g., factory reset failed) are shown as toasts.
	const onResetError = (error: RouterError) => {
		if (error?.data?.code === 'UNAUTHORIZED' || error?.data?.code === 'TOO_MANY_REQUESTS') {
			setRouterError(error)
		} else {
			toast.error(t('factory-reset-failed', {message: error.message}), {area: 'umbrelos'})
		}
		setTriggered(false)

		// Prevent the post-action reload when an error occurs
		setShouldReloadOnRunning(false)
	}
	const onPowerActionError = (error: RouterError) => {
		toast.error(t('something-went-wrong'), {area: 'umbrelos', description: error.message})
		setPowerAction(undefined)
		setTriggered(false)
		setShouldReloadOnRunning(false)
	}
	const getError = () => routerError
	const clearError = () => setRouterError(null)
	// Allow external code to suppress errors (e.g., RAID setup doing its own restart flow)
	// This sets a separate flag so it doesn't trigger reload-on-running behavior
	const suppressErrors = () => setErrorsSuppressedOnly(true)

	const queryClient = useQueryClient()
	const utils = trpcReact.useUtils()

	// When the action completes, remember whether it was a success or a failure
	// and potentially clean up left-over state so the failed action can be
	// attempted again. We use `failure` below to trigger the error cover.
	const onSuccess = (success: boolean) => {
		setFailure(!success)
		utils.system.status.cancel() // avoid receiving an outdated status
		if (!success) {
			setTriggered(false)
			setShouldReloadOnRunning(false)
		}
	}
	const acceptPowerAction = (status: PowerActionStatus) => (success: boolean) => {
		onSuccess(success)
		setPowerAction(success ? {status, phase: 'accepted'} : undefined)
	}
	const beginPowerAction = (status: PowerActionStatus) => () => {
		onMutate()
		setPowerAction({status, phase: 'pending'})
	}

	const restart = useRestart({
		onMutate: beginPowerAction('restarting'),
		onSuccess: acceptPowerAction('restarting'),
		onError: onPowerActionError,
	})
	const shutdown = useShutdown({
		onMutate: beginPowerAction('shutting-down'),
		onSuccess: acceptPowerAction('shutting-down'),
		onError: onPowerActionError,
	})
	const update = useUpdate({onMutate, onSuccess})
	const migrate = useMigrate({onMutate, onSuccess})
	const reset = useReset({onMutate, onError: onResetError})

	// During triggered actions (device reboots, updates, etc.) we poll at 500ms
	// with no retry so the UI detects the backend coming back ASAP: requests fail
	// instantly (ECONNREFUSED) while the device is down, then the first success
	// triggers the post-restart redirect. Without fast polling the user would stare
	// at the cover for up to 10s after the device is already ready.
	// During normal operation a failed check is followed by one every second, so
	// the dashboard is back the moment the device is.
	const systemStatusQ = trpcReact.system.status.useQuery(undefined, {
		refetchInterval: (query) => {
			if (triggered) return 500
			return query.state.status === 'error' ? MS_PER_SECOND : 10 * MS_PER_SECOND
		},
		gcTime: 0,
		retry: false,
	})

	const expectedDowntime = triggered || errorsSuppressedOnly
	// A new check without cached status briefly becomes pending, so having been
	// fetched without getting a status counts as failing too.
	const failing = systemStatusQ.isError || (systemStatusQ.isFetched && systemStatusQ.data === undefined)

	// One failed check says little, least of all one made as the tab comes back
	// into view: a laptop that has just woken up needs a few seconds to rejoin its
	// network. So the connection only counts as lost once the checks have kept
	// failing for 15 seconds with the tab in view. The 15 seconds start over on
	// every return to the tab, and once they are up the connection stays lost
	// until a check succeeds.
	const hidden = useDocumentHidden()
	const [failedTooLong, setFailedTooLong] = useState(false)
	useEffect(() => {
		if (!failing) {
			setFailedTooLong(false)
			return
		}
		if (hidden) return
		const timeout = setTimeout(() => setFailedTooLong(true), 15 * MS_PER_SECOND)
		return () => clearTimeout(timeout)
	}, [failing, hidden])
	// Planned downtime is left to its existing UI
	const connectionLost = failing && failedTooLong && !expectedDowntime

	// Status is `undefined` upon mount. During a reboot, React Query can keep the
	// last successful status while newer requests fail, so error state matters too.
	const status = systemStatusQ.data
	const prevStatus: SystemStatus | undefined = usePreviousDistinct(status)

	// If status moves away from 'running' without onMutate (e.g., restore),
	// set `triggered` to enable fast polling and the post-restart redirect.
	useEffect(() => {
		if (!triggered && status && status !== 'running') {
			setTriggered(true)
		}
	}, [status, triggered])

	// When global system state is triggered and status switches to anything but
	// 'running', we know that the action is now in progress. So we'll now wait
	// until the system becomes 'running' again before reloading the UI.
	// For restart and shutdown, a failed status request counts only after the
	// mutation was acknowledged. This prevents an existing connection error from
	// turning an action that never reached umbreld into a reload loop.
	useEffect(() => {
		const acceptedPowerActionWentOffline =
			powerAction?.phase === 'accepted' && (status !== 'running' || systemStatusQ.isError)
		const otherActionWentOffline = !powerAction && status !== 'running'
		if ((acceptedPowerActionWentOffline || otherActionWentOffline) && triggered && !shouldReloadOnRunning) {
			setShouldReloadOnRunning(true)
		}
	}, [powerAction, setShouldReloadOnRunning, shouldReloadOnRunning, status, systemStatusQ.isError, triggered])

	// When the system becomes running again after setting shouldReloadOnRunning
	// above, reload the UI while preserving the session, in turn
	// resetting global system state provider incl. its various state vars.
	useEffect(() => {
		if (status === 'running' && !systemStatusQ.isError && shouldReloadOnRunning && !reloadScheduled.current) {
			reloadScheduled.current = true
			// shouldReloadOnRunning is stored in local storage for when the user
			// manually reloads the page even though they shouldn't. Hence we unset it
			// explicitly here and delay for a moment to be sure that local storage
			// has been updated.
			setShouldReloadOnRunning(false)
			setReloadPending(true)
			setTimeout(() => {
				queryClient.cancelQueries()
				location.href = '/'
			}, 500)
			return
		}
	}, [
		status,
		prevStatus,
		shouldReloadOnRunning,
		setShouldReloadOnRunning,
		queryClient,
		systemStatusQ.isError,
		triggered,
	])

	const acceptedShutdown = powerAction?.phase === 'accepted' && powerAction.status === 'shutting-down'
	const observedShutdown = !powerAction && status === 'shutting-down'
	const shutdownWentOffline =
		(acceptedShutdown || observedShutdown) && (systemStatusQ.isError || systemStatusQ.failureCount > 0)

	// Show the shutdown-complete cover after the accepted shutdown goes offline.
	// Cleanup prevents a failed attempt from completing the timer during a retry.
	useEffect(() => {
		if (!shutdownWentOffline) return
		const timeout = setTimeout(() => setShutdownComplete(true), 30 * MS_PER_SECOND)
		return () => clearTimeout(timeout)
	}, [shutdownWentOffline])

	// We poll for restore errors only while the system is 'restoring' (not during other non-running states)
	// - After we just transitioned from 'restoring' -> 'running', we do one more fetch to catch an error reported at the boundary
	// - If a failure is already latched, keep enabled so the button remains available, but
	//   we won't poll (refetchInterval is 0 when not restoring)
	const isRestoring = status === 'restoring'
	const justFinishedRestoring = prevStatus === 'restoring' && status === 'running'
	const shouldPollRestoreError = isRestoring || restoreFailure || (justFinishedRestoring && !restoreFailure)

	const restoreErrorQ = trpcReact.backups.restoreStatus.useQuery(undefined, {
		enabled: shouldPollRestoreError,
		refetchInterval: isRestoring ? 500 : 0,
		select: (d) => !!d?.error,
	})

	useEffect(() => {
		if (restoreErrorQ.data) setRestoreFailure(true)
	}, [restoreErrorQ.data])

	// Once the device has answered, the app's routes render. A page outside the
	// app's shared wallpaper never takes over the boot wallpaper painted at load,
	// so it goes then (see releaseBootWallpaperUnlessClaimed)
	const statusKnown = status !== undefined
	useEffect(() => {
		if (statusKnown) return releaseBootWallpaperUnlessClaimed()
	}, [statusKnown])

	// When we come back online, continue showing the previous state until the page reloads,
	// plus, when the action failed, we should show the failure cover until the user interacts with it.
	// When an external flow owns the restart UX (suppressErrors), render no cover at all — the flow
	// shows its own progress screen and handles the post-restart redirect itself.
	let statusToShow = status
	if (errorsSuppressedOnly || powerAction?.phase === 'pending') {
		statusToShow = undefined
	} else if (powerAction?.phase === 'accepted') {
		statusToShow = powerAction.status
	} else if ((triggered || failure || restoreFailure) && (!status || status === 'running')) {
		statusToShow = prevStatus
	}

	// Debug info can be activated by adding the local storage key 'debug' with a value of `true`
	const debugInfo = (
		<DebugOnlyBare>
			<div className='fixed right-0 bottom-0 origin-bottom-right scale-50' style={{zIndex: 1000}}>
				<JSONTree
					data={{
						status,
						prevStatus,
						statusToShow,
						powerAction,
						triggered,
						failure,
						restoreFailure,
						shouldReloadOnRunning,
						shutdownWentOffline,
						shutdownComplete,
						statusIsError: systemStatusQ.isError,
						failureCount: systemStatusQ.failureCount,
					}}
				/>
			</div>
		</DebugOnlyBare>
	)

	// Covers are shown based on system status; restore behaves like others now
	if (connectionLost) {
		return <ConnectionLostScreen error={systemStatusQ.error} onReconnect={() => void systemStatusQ.refetch()} />
	}

	// Until the device has answered once there is nothing to show. The answer
	// usually takes tens of milliseconds, so the wallpaper painted at load stays
	// up meanwhile rather than a black cover flashing over it (see GateLoading)
	if (status === undefined) {
		return (
			<>
				<GateLoading />
				{debugInfo}
			</>
		)
	}

	switch (statusToShow) {
		case undefined:
		case 'running': {
			// Only where the page itself would show: a cover still up stays up
			if (reloadPending || (status === 'running' && !systemStatusQ.isError && shouldReloadOnRunning)) {
				return <GateLoading />
			}
			return (
				<GlobalSystemStateContext
					value={{
						shutdown,
						restart,
						update,
						migrate,
						reset,
						getError,
						clearError,
						isPowerActionPending: powerAction?.phase === 'pending',
						suppressErrors,
					}}
				>
					{children}
					{debugInfo}
				</GlobalSystemStateContext>
			)
		}
		case 'restoring': {
			return (
				<>
					<RestoreCover />
					{debugInfo}
				</>
			)
		}
		case 'shutting-down': {
			if (shutdownComplete) {
				return (
					<Cover
						surface='black'
						mark='logo-dimmed'
						title={t('shut-down.complete')}
						description={t('shut-down.complete-text')}
					/>
				)
			} else {
				return (
					<>
						<ShuttingDownCover />
						{debugInfo}
					</>
				)
			}
		}
		case 'restarting': {
			return (
				<>
					<RestartingCover />
					{debugInfo}
				</>
			)
		}
		case 'updating': {
			return (
				<>
					<UpdatingCover onRetry={() => update()} />
					{debugInfo}
				</>
			)
		}
		case 'migrating': {
			return (
				<>
					<MigratingCover onRetry={migrate} />
					{debugInfo}
				</>
			)
		}
		case 'resetting': {
			return (
				<>
					<ResettingCover />
					{debugInfo}
				</>
			)
		}
	}
	assertUnreachable(statusToShow)
}

export function useGlobalSystemState() {
	const ctx = useContext(GlobalSystemStateContext)
	if (!ctx) throw new Error('`useGlobalSystemState` must be used within `GlobalSystemStateProvider`')

	return ctx
}
