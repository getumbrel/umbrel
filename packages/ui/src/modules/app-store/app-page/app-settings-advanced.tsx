import {useEffect, type Dispatch, type SetStateAction} from 'react'
import {useTranslation} from 'react-i18next'
import {TbCpu, TbFileText, TbPlayerPause, TbPlayerPlay, TbTerminal2, TbVariable} from 'react-icons/tb'
import {type To} from 'react-router-dom'

import {prefetchGlobalDialog} from '@/modules/global-dialogs'
import {trpcReact, UserApp} from '@/trpc/trpc'
import {useLinkToDialog} from '@/utils/dialog'

import {
	EnvironmentVariablesSettings,
	type AppCustomEnvironmentVariable,
	type AppEnvironmentVariable,
} from './app-settings-environment'
import {BackButton, SettingsNavigationRow, SettingsViewHeader} from './shared'

export function AdvancedSettingsView({
	app,
	variableCount,
	variablesModified,
	onBack,
	onEnvironmentVariables,
	onRuntimeComponents,
	onNavigate,
}: {
	app: UserApp
	variableCount: number
	variablesModified: boolean
	onBack: () => void
	onEnvironmentVariables: () => void
	onRuntimeComponents: () => void
	// Routed through the dialog so unsaved changes are confirmed before leaving
	onNavigate: (to: To) => void
}) {
	const {t} = useTranslation()
	const linkToDialog = useLinkToDialog()
	const runtimeQuery = trpcReact.apps.runtimeStatus.useQuery({appId: app.id})

	// The terminal and logs are a click away, and take this dialog's place the moment they can mount
	useEffect(() => {
		prefetchGlobalDialog('terminal')
		prefetchGlobalDialog('troubleshoot')
	}, [])

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('app-settings.title')}</BackButton>

			<SettingsViewHeader
				title={t('app-settings.advanced.title')}
				description={t('app-settings.advanced.description')}
			/>

			<div className='flex flex-col gap-y-3'>
				{runtimeQuery.data?.components.length ? (
					<SettingsNavigationRow
						title='Runtime components'
						description={`${runtimeQuery.data.components.length} independently managed components`}
						onClick={onRuntimeComponents}
						icon={TbCpu}
						tone={4}
					/>
				) : null}
				<SettingsNavigationRow
					title={t('app-settings.environment.title')}
					description={
						variableCount > 0
							? t('app-settings.advanced.variables-set', {count: variableCount})
							: t('app-settings.advanced.variables-none')
					}
					onClick={onEnvironmentVariables}
					modified={variablesModified}
					icon={TbVariable}
					tone={1}
				/>
				<SettingsNavigationRow
					title={t('app-settings.advanced.open-terminal')}
					description={t('app-settings.advanced.open-terminal-description', {app: app.name})}
					onClick={() => onNavigate(linkToDialog('terminal', {for: app.id}))}
					icon={TbTerminal2}
					tone={2}
				/>
				<SettingsNavigationRow
					title={t('app-settings.advanced.view-logs')}
					description={t('app-settings.advanced.view-logs-description', {app: app.name})}
					onClick={() => onNavigate(linkToDialog('troubleshoot', {for: app.id}))}
					icon={TbFileText}
					tone={3}
				/>
			</div>
		</div>
	)
}

export function EnvironmentSettingsView({
	app,
	variables,
	setVariables,
	customVariables,
	setCustomVariables,
	onBack,
}: {
	app: UserApp
	variables: AppEnvironmentVariable[]
	setVariables: Dispatch<SetStateAction<AppEnvironmentVariable[]>>
	customVariables: AppCustomEnvironmentVariable[]
	setCustomVariables: Dispatch<SetStateAction<AppCustomEnvironmentVariable[]>>
	onBack: () => void
}) {
	const {t} = useTranslation()

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('app-settings.advanced.title')}</BackButton>

			<SettingsViewHeader
				title={t('app-settings.environment.title')}
				description={t('app-settings.environment.page-description')}
			/>

			<EnvironmentVariablesSettings
				app={app}
				variables={variables}
				setVariables={setVariables}
				customVariables={customVariables}
				setCustomVariables={setCustomVariables}
			/>
		</div>
	)
}

export function RuntimeComponentsSettingsView({app, onBack}: {app: UserApp; onBack: () => void}) {
	const query = trpcReact.apps.runtimeStatus.useQuery({appId: app.id}, {refetchInterval: 3000})
	const utils = trpcReact.useUtils()
	const start = trpcReact.apps.runtimeStart.useMutation({
		onSuccess: () => utils.apps.runtimeStatus.invalidate({appId: app.id}),
	})
	const stop = trpcReact.apps.runtimeStop.useMutation({
		onSuccess: () => utils.apps.runtimeStatus.invalidate({appId: app.id}),
	})

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>Advanced settings</BackButton>
			<SettingsViewHeader
				title='Runtime components'
				description='Each service can run independently in Termux, a Linux userspace, or a QEMU virtual machine'
			/>
			{query.isLoading ? <p className='text-12 text-white/45'>Loading runtime status…</p> : null}
			{query.error ? <p className='text-12 text-red-300/80'>{query.error.message}</p> : null}
			{start.error ? <p className='text-12 text-red-300/80'>{start.error.message}</p> : null}
			{stop.error ? <p className='text-12 text-red-300/80'>{stop.error.message}</p> : null}
			<div className='flex flex-col gap-y-2'>
				{query.data?.components.map((component) => {
					const process = query.data.processes.find((entry) => entry.componentId === component.id)
					const plan = query.data.plans.find((entry) => entry.componentId === component.id)
					const unsupported = plan?.status === 'unsupported'
					const state = unsupported ? 'unsupported' : (process?.state ?? 'stopped')
					const active = state === 'running' || state === 'starting'
					return (
						<div key={component.id} className='flex items-center justify-between gap-3 rounded-12 bg-white/6 p-3'>
							<div className='min-w-0'>
								<div className='truncate text-13 font-medium text-white/85'>{component.id}</div>
								<div className='text-11 text-white/45'>
									{component.runtime} · {component.architecture} · {state}
								</div>
								{plan?.reason ? <div className='mt-1 text-11 text-yellow-200/70'>{plan.reason}</div> : null}
								{process?.error ? <div className='mt-1 text-11 text-red-300/80'>{process.error}</div> : null}
							</div>
							<button
								type='button'
								disabled={unsupported || start.isPending || stop.isPending}
								onClick={() =>
									active
										? stop.mutate({appId: app.id, componentId: component.id})
										: start.mutate({appId: app.id, componentId: component.id})
								}
								className='flex shrink-0 items-center gap-1.5 rounded-8 bg-white/10 px-3 py-2 text-12 text-white/80 hover:bg-white/15 disabled:opacity-40'
							>
								{unsupported ? null : active ? (
									<TbPlayerPause className='size-3.5' />
								) : (
									<TbPlayerPlay className='size-3.5' />
								)}
								{unsupported ? 'Unavailable' : active ? 'Stop' : 'Start'}
							</button>
						</div>
					)
				})}
			</div>
		</div>
	)
}
