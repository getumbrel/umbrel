import {useState} from 'react'
import {useTranslation} from 'react-i18next'
import {TbKey} from 'react-icons/tb'

import {Button} from '@/components/ui/button'
import {CopyableField} from '@/components/ui/copyable-field'
import {PickList, PickListAdd, PickListHeading, PickListRow} from '@/components/ui/pick-list'
import {Switch} from '@/components/ui/switch'
import {toast} from '@/components/ui/toast'
import {useHostname} from '@/hooks/use-network-settings'
import {cn} from '@/lib/utils'
import {BackButton} from '@/routes/settings/_components/shared'
import {trpcReact} from '@/trpc/trpc'

export function SshSettingsPanel({onBack}: {onBack: () => void}) {
	const {t} = useTranslation()
	const {hostname} = useHostname()
	const [addingKey, setAddingKey] = useState(false)

	const utils = trpcReact.useUtils()
	const settingsQ = trpcReact.system.getSshSettings.useQuery()
	const mutationOptions = {
		onError: (error: {message: string}) =>
			toast.error(t('ssh-settings.error', {message: error.message}), {area: 'settings'}),
		// A change is stored before SSH is restarted with it, so ask again even after an error
		onSettled: () => utils.system.getSshSettings.invalidate(),
	}
	const setEnabled = trpcReact.system.setSshEnabled.useMutation(mutationOptions)
	const setPasswordAuthentication = trpcReact.system.setSshPasswordAuthentication.useMutation(mutationOptions)
	const removeKey = trpcReact.system.removeSshKey.useMutation(mutationOptions)

	const settings = settingsQ.data
	const saving = setEnabled.isPending || setPasswordAuthentication.isPending || removeKey.isPending
	// Shown as asked for while it is saved
	const enabled = setEnabled.isPending ? setEnabled.variables : (settings?.enabled ?? false)
	const passwordAuthentication = setPasswordAuthentication.isPending
		? setPasswordAuthentication.variables
		: (settings?.passwordAuthentication ?? false)
	const keys = settings?.authorizedKeys ?? []

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('advanced-settings')}</BackButton>
			<div className='space-y-1 px-1'>
				<h3 className='text-18 leading-tight font-semibold'>{t('ssh-settings.title')}</h3>
				<p className='text-13 leading-tight text-white/45'>{t('ssh-settings.panel-description')}</p>
			</div>

			<div className='flex flex-col gap-3 rounded-12 bg-white/6 p-4'>
				<label className='flex items-start gap-x-4'>
					<div className='min-w-0 flex-1'>
						<h3 className='text-15 leading-tight font-medium -tracking-2'>{t('ssh-settings.access')}</h3>
						<p className='mt-1 text-13 leading-snug text-white/50'>
							{enabled ? t('ssh-settings.access-on-description') : t('ssh-settings.access-off-description')}
						</p>
					</div>
					<Switch
						checked={enabled}
						onCheckedChange={(checked) => setEnabled.mutate(checked)}
						disabled={!settings || saving}
					/>
				</label>
				{enabled && <CopyableField narrow className='w-full' value={`ssh umbrel@${hostname}.local`} />}
			</div>

			{enabled && (
				<>
					<section className='flex flex-col gap-3'>
						<PickListHeading title={t('ssh-settings.keys')} description={t('ssh-settings.keys-description')} />
						<PickList
							note={keys.length === 0 && !passwordAuthentication ? t('ssh-settings.no-way-in') : undefined}
							add={
								addingKey ? (
									<AddKeyForm onDone={() => setAddingKey(false)} />
								) : (
									<PickListAdd onClick={() => setAddingKey(true)} disabled={!settings}>
										{t('ssh-settings.add-key')}
									</PickListAdd>
								)
							}
						>
							{keys.map((key) => {
								const name = key.comment || t('ssh-settings.unnamed-key')
								return (
									<PickListRow
										key={key.fingerprint}
										icon={<TbKey className='size-5 text-white/70' />}
										onRemove={() => removeKey.mutate({fingerprint: key.fingerprint})}
										removeLabel={t('ssh-settings.remove-key', {name})}
										removeDisabled={saving}
									>
										<div className='min-w-0 flex-1 py-2'>
											<div className='truncate text-14 -tracking-2'>{name}</div>
											<div className='truncate font-mono text-11 text-white/40 contrast-more:text-white/70'>
												{key.fingerprint}
											</div>
										</div>
									</PickListRow>
								)
							})}
						</PickList>
					</section>

					<label className='flex items-start gap-x-4 rounded-12 bg-white/6 p-4'>
						<div className='min-w-0 flex-1'>
							<h3 className='flex flex-wrap items-center gap-x-2 gap-y-1 text-15 leading-tight font-medium -tracking-2'>
								{t('ssh-settings.password')}
								<span className='rounded-full bg-yellow-500/10 px-2 py-1 text-11 leading-none font-medium tracking-normal text-yellow-200/80'>
									{t('ssh-settings.not-recommended')}
								</span>
							</h3>
							<p className='mt-1 text-13 leading-snug text-white/50'>{t('ssh-settings.password-description')}</p>
						</div>
						<Switch
							checked={passwordAuthentication}
							onCheckedChange={(checked) => setPasswordAuthentication.mutate(checked)}
							disabled={!settings || saving}
						/>
					</label>
				</>
			)}
		</div>
	)
}

// Takes the place of the list's add row while a key is being pasted in
function AddKeyForm({onDone}: {onDone: () => void}) {
	const {t} = useTranslation()
	const [key, setKey] = useState('')
	const utils = trpcReact.useUtils()
	const addKey = trpcReact.system.addSshKey.useMutation({
		onSuccess: onDone,
		// The key is stored before SSH is restarted with it, so it may be there even after an error
		onSettled: () => utils.system.getSshSettings.invalidate(),
	})

	// What was wrong with the key is said under it, where it can be put right
	const error = addKey.error
		? addKey.error.message.includes('[invalid-ssh-key]')
			? t('ssh-settings.invalid-key')
			: addKey.error.message.includes('[ssh-key-exists]')
				? t('ssh-settings.key-exists')
				: t('ssh-settings.error', {message: addKey.error.message})
		: undefined

	return (
		<form
			className='flex flex-col gap-3 p-4'
			onSubmit={(event) => {
				event.preventDefault()
				addKey.mutate({key})
			}}
		>
			<textarea
				autoFocus
				rows={3}
				spellCheck={false}
				autoCapitalize='off'
				autoCorrect='off'
				aria-label={t('ssh-settings.add-key-label')}
				aria-invalid={!!error}
				placeholder={t('ssh-settings.add-key-placeholder')}
				value={key}
				onChange={(event) => {
					setKey(event.target.value)
					addKey.reset()
				}}
				className={cn(
					'w-full resize-none rounded-8 border-px border-white/10 bg-white/4 px-3 py-2.5 font-mono text-12 leading-snug break-all text-white/90 transition-colors placeholder:text-white/30 hover:bg-white/6 focus-visible:border-white/50 focus-visible:bg-white/10 focus-visible:outline-hidden md:border-hpx',
					error && 'border-destructive2-lightest',
				)}
			/>
			<p className={cn('text-12 leading-snug text-white/40', error && 'text-destructive2-lightest')} aria-live='polite'>
				{error ?? t('ssh-settings.add-key-hint')}
			</p>
			<div className='flex justify-end gap-2'>
				<Button type='button' size='md' onClick={onDone}>
					{t('cancel')}
				</Button>
				<Button type='submit' size='md' variant='primary' disabled={!key.trim() || addKey.isPending}>
					{t('ssh-settings.add-key-submit')}
				</Button>
			</div>
		</form>
	)
}
