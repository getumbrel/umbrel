import {AnimatePresence, motion, useReducedMotion} from 'motion/react'
import {useEffect, useRef, useState, type ReactNode} from 'react'
import {useTranslation} from 'react-i18next'
import {PiKeyFill, PiTerminalWindowFill} from 'react-icons/pi'
import {TbCheck, TbCopy} from 'react-icons/tb'
import {useCopyToClipboard} from 'react-use'

import {AnimatedHeight} from '@/components/ui/animated-height'
import {Button} from '@/components/ui/button'
import {PickList, PickListAdd, PickListHeading, PickListRow} from '@/components/ui/pick-list'
import {Switch} from '@/components/ui/switch'
import {toast} from '@/components/ui/toast'
import {useHostname} from '@/hooks/use-network-settings'
import {cn} from '@/lib/utils'
import {SettingsListIcon} from '@/routes/settings/_components/list-row'
import {BackButton} from '@/routes/settings/_components/shared'
import {RouterOutput, trpcReact} from '@/trpc/trpc'

type SshSettings = RouterOutput['system']['getSshSettings']

export function SshSettingsPanel({onBack}: {onBack: () => void}) {
	const {t} = useTranslation()
	const settingsQ = trpcReact.system.getSshSettings.useQuery()

	return (
		<div className='flex flex-col'>
			<BackButton onClick={onBack}>{t('advanced-settings')}</BackButton>
			{/* Drawn once the settings are in, so that what is on is there from the start
			    and only a change the owner makes is animated */}
			{settingsQ.data ? (
				<SshSettingsContent settings={settingsQ.data} />
			) : (
				<div className='mt-5 overflow-hidden rounded-12 bg-white/6'>
					<SshSwitch checked={false} disabled />
					{settingsQ.isError && (
						<p className='border-t border-white/6 px-4 py-3.5 text-13 leading-snug text-white/50' role='alert'>
							{t('ssh-settings.load-error')}
						</p>
					)}
				</div>
			)}
		</div>
	)
}

function SshSettingsContent({settings}: {settings: SshSettings}) {
	const {t} = useTranslation()
	const {hostname} = useHostname()
	const [addingKey, setAddingKey] = useState(false)
	const keysCard = useRef<HTMLDivElement>(null)

	const utils = trpcReact.useUtils()
	const mutationOptions = {
		onError: (error: {message: string}) =>
			toast.error(t('ssh-settings.error', {message: error.message}), {area: 'settings'}),
		// A change is stored before SSH is restarted with it, so ask again even after an error
		onSettled: () => utils.system.getSshSettings.invalidate(),
	}
	const setEnabled = trpcReact.system.setSshEnabled.useMutation(mutationOptions)
	const setPasswordAuthentication = trpcReact.system.setSshPasswordAuthentication.useMutation(mutationOptions)
	const removeKey = trpcReact.system.removeSshKey.useMutation(mutationOptions)

	const saving = setEnabled.isPending || setPasswordAuthentication.isPending || removeKey.isPending
	// Shown as asked for while it is saved
	const enabled = setEnabled.isPending ? setEnabled.variables : settings.enabled
	const passwordAuthentication = setPasswordAuthentication.isPending
		? setPasswordAuthentication.variables
		: settings.passwordAuthentication
	const keys = settings.authorizedKeys
	// On with no key and no password, SSH runs and lets nobody in
	const wayIn = keys.length > 0 || passwordAuthentication

	// Adding puts the keyboard back on the row to add with, ready for another
	const closeAddKey = () => {
		setAddingKey(false)
		requestAnimationFrame(() => keysCard.current?.querySelector<HTMLElement>('[data-pick-list-add]')?.focus())
	}

	return (
		<>
			<div className='mt-5 overflow-hidden rounded-12 bg-white/6'>
				<SshSwitch
					checked={enabled}
					onCheckedChange={(checked) => setEnabled.mutate(checked)}
					disabled={saving}
					saving={setEnabled.isPending}
				/>
				{/* What to do next: run this, or first give SSH someone to let in */}
				<Appear show={enabled}>
					<div className='border-t border-white/6'>
						<AnimatedHeight>
							<AnimatePresence mode='wait' initial={false}>
								<Fade key={wayIn ? 'command' : 'no-way-in'}>
									{wayIn ? (
										<ConnectCommand command={`ssh umbrel@${hostname}.local`} />
									) : (
										<p className='flex gap-2.5 px-4 py-3.5 text-13 leading-snug text-white/60 contrast-more:text-white/80'>
											<span className='mt-[0.4em] size-1.5 shrink-0 rounded-full bg-[#F5A623]' aria-hidden />
											{t('ssh-settings.no-way-in')}
										</p>
									)}
								</Fade>
							</AnimatePresence>
						</AnimatedHeight>
					</div>
				</Appear>
			</div>

			<Appear show={enabled}>
				<div className='flex flex-col gap-6 pt-6'>
					<section className='flex flex-col gap-3'>
						<PickListHeading title={t('ssh-settings.keys')} description={t('ssh-settings.keys-description')} />
						<div ref={keysCard}>
							<PickList
								add={
									<AnimatedHeight>
										{addingKey ? (
											<AddKeyForm onDone={closeAddKey} />
										) : (
											<PickListAdd onClick={() => setAddingKey(true)}>{t('ssh-settings.add-key')}</PickListAdd>
										)}
									</AnimatedHeight>
								}
							>
								{keys.map((key) => {
									const name = key.comment || t('ssh-settings.unnamed-key')
									return (
										<PickListRow
											key={key.fingerprint}
											icon={
												<span className='flex size-6 items-center justify-center rounded-6 bg-white/10'>
													<PiKeyFill className='size-3.5 text-white/80' />
												</span>
											}
											onRemove={() => removeKey.mutate({fingerprint: key.fingerprint})}
											removeLabel={t('ssh-settings.remove-key', {name})}
											removeDisabled={saving}
										>
											<div className='min-w-0 flex-1 py-2'>
												<div className='truncate text-14 -tracking-2' title={name}>
													{name}
												</div>
												<div
													className='truncate font-mono text-11 text-white/40 contrast-more:text-white/70'
													title={key.fingerprint}
												>
													{key.fingerprint}
												</div>
											</div>
										</PickListRow>
									)
								})}
							</PickList>
						</div>
					</section>

					<label className='flex items-start gap-x-4 rounded-12 bg-white/6 p-4'>
						<div className='min-w-0 flex-1'>
							<h3 className='text-15 leading-tight font-medium -tracking-2'>{t('ssh-settings.password')}</h3>
							<p className='mt-1 text-13 leading-snug text-white/50'>{t('ssh-settings.password-description')}</p>
						</div>
						<Switch
							className={cn(setPasswordAuthentication.isPending && 'umbrel-pulse')}
							checked={passwordAuthentication}
							onCheckedChange={(checked) => setPasswordAuthentication.mutate(checked)}
							disabled={saving}
						/>
					</label>
				</div>
			</Appear>
		</>
	)
}

// The page's name and its one switch
function SshSwitch({
	checked,
	onCheckedChange,
	disabled,
	saving,
}: {
	checked: boolean
	onCheckedChange?: (checked: boolean) => void
	disabled?: boolean
	saving?: boolean
}) {
	const {t} = useTranslation()
	return (
		<label className='flex items-center gap-3 p-4'>
			<SettingsListIcon
				icon={PiTerminalWindowFill}
				className='size-9 rounded-10 [--settings-row-tone:var(--color-brand)]'
				iconClassName='size-[18px]'
			/>
			<div className='min-w-0 flex-1'>
				<h3 className='text-15 leading-tight font-medium -tracking-2'>{t('ssh-settings.title')}</h3>
				<p className='mt-1 text-13 leading-snug text-balance text-white/50'>{t('ssh-settings.description')}</p>
			</div>
			<Switch
				className={cn(saving && 'umbrel-pulse')}
				checked={checked}
				onCheckedChange={onCheckedChange}
				disabled={disabled}
			/>
		</label>
	)
}

// What turning SSH on brings with it fades in, and fades out before it goes. Nothing
// is left below it to be pushed about, and the window around it follows its height.
function Appear({show, children}: {show: boolean; children: ReactNode}) {
	const reducedMotion = useReducedMotion() ?? false
	return (
		<AnimatePresence initial={false}>
			{show && (
				<motion.div
					initial={{opacity: 0}}
					animate={{opacity: 1, transition: {duration: reducedMotion ? 0 : 0.25, ease: 'easeOut'}}}
					exit={{opacity: 0, transition: {duration: reducedMotion ? 0 : 0.12, ease: 'easeOut'}}}
				>
					{children}
				</motion.div>
			)}
		</AnimatePresence>
	)
}

// One line taking another's place
function Fade({children}: {children: ReactNode}) {
	const reducedMotion = useReducedMotion() ?? false
	return (
		<motion.div
			initial={{opacity: 0}}
			animate={{opacity: 1}}
			exit={{opacity: 0}}
			transition={{duration: reducedMotion ? 0 : 0.15, ease: 'easeOut'}}
		>
			{children}
		</motion.div>
	)
}

// The command that logs in, copied whole by pressing anywhere on it. A long hostname
// wraps: cut short, the command would be no use to read.
function ConnectCommand({command}: {command: string}) {
	const {t} = useTranslation()
	const [, copyToClipboard] = useCopyToClipboard()
	const [copied, setCopied] = useState(false)
	const timer = useRef<ReturnType<typeof setTimeout>>(undefined)
	useEffect(() => () => clearTimeout(timer.current), [])

	return (
		<button
			type='button'
			onClick={() => {
				copyToClipboard(command)
				setCopied(true)
				clearTimeout(timer.current)
				timer.current = setTimeout(() => setCopied(false), 1600)
			}}
			className='group flex w-full items-start gap-2.5 px-4 py-3.5 text-left font-mono text-13 leading-snug outline-hidden transition-colors hover:bg-white/4 focus-visible:bg-white/6'
		>
			<span className='text-white/30 select-none contrast-more:text-white/60' aria-hidden>
				$
			</span>
			<span className='min-w-0 flex-1 wrap-anywhere text-white/85'>{command}</span>
			<span className='sr-only'>{t('copy')}</span>
			<span className='relative mt-px size-4 shrink-0' aria-hidden>
				<TbCopy
					className={cn(
						'absolute inset-0 size-4 text-white/40 transition-[opacity,scale,color] duration-150 ease-out group-hover:text-white/70 group-focus-visible:text-white/70 motion-reduce:transition-none',
						copied && 'scale-50 opacity-0',
					)}
				/>
				<TbCheck
					className={cn(
						'absolute inset-0 size-4 text-success-light transition-[opacity,scale] duration-150 ease-out motion-reduce:transition-none',
						!copied && 'scale-50 opacity-0',
					)}
				/>
			</span>
			{/* The tick only shows it was copied; this says it */}
			<span role='status' className='sr-only'>
				{copied ? t('clipboard.copied') : ''}
			</span>
		</button>
	)
}

// A key as it is in a .pub file: its type, the key itself and maybe a name. The same
// test umbreld makes, so that what can't be a key is said without asking it.
const PUBLIC_KEY = /^[a-z0-9@.-]+ [A-Za-z0-9+/]+={0,2}( [^\r\n]*)?$/
// The other half of the pair, which belongs nowhere but the computer it was made on
const PRIVATE_KEY = /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/

type KeyProblem = 'invalid' | 'private' | 'exists' | {message: string}

function keyProblem(key: string): KeyProblem | undefined {
	if (PRIVATE_KEY.test(key)) return 'private'
	if (!PUBLIC_KEY.test(key.trim())) return 'invalid'
	return undefined
}

// Takes the place of the list's add row while a key is being pasted in
function AddKeyForm({onDone}: {onDone: () => void}) {
	const {t} = useTranslation()
	const [key, setKey] = useState('')
	const [problem, setProblem] = useState<KeyProblem>()
	const field = useRef<HTMLTextAreaElement>(null)
	const utils = trpcReact.useUtils()
	const addKey = trpcReact.system.addSshKey.useMutation({
		onSuccess: onDone,
		onError: (error) =>
			setProblem(
				error.message.includes('[invalid-ssh-key]')
					? 'invalid'
					: error.message.includes('[ssh-key-exists]')
						? 'exists'
						: {message: error.message},
			),
		// The key is stored before SSH is restarted with it, so it may be there even after an error
		onSettled: () => utils.system.getSshSettings.invalidate(),
	})

	// The field grows with what is pasted into it, so a whole key can be read back
	useEffect(() => {
		const element = field.current
		if (!element) return
		element.style.height = 'auto'
		element.style.height = `${element.scrollHeight + 2}px`
	}, [key])

	// Escape puts the form away, not the dialog around it. The dialog hears Escape on
	// the document before the field does, so it is caught on its way down from the window.
	const form = useRef<HTMLFormElement>(null)
	useEffect(() => {
		const onEscape = (event: KeyboardEvent) => {
			if (event.key !== 'Escape' || !form.current?.contains(event.target as Node)) return
			event.stopPropagation()
			onDone()
		}
		window.addEventListener('keydown', onEscape, {capture: true})
		return () => window.removeEventListener('keydown', onEscape, {capture: true})
	}, [onDone])

	const submit = () => {
		if (!key.trim() || addKey.isPending) return
		const found = keyProblem(key)
		setProblem(found)
		// A private key goes no further than this field
		if (!found) addKey.mutate({key})
	}

	// What was wrong with the key is said under it, where it can be put right
	const error = !problem
		? undefined
		: problem === 'private'
			? t('ssh-settings.private-key')
			: problem === 'invalid'
				? t('ssh-settings.invalid-key')
				: problem === 'exists'
					? t('ssh-settings.key-exists')
					: t('ssh-settings.error', {message: problem.message})

	return (
		<form
			ref={form}
			className='flex flex-col gap-3 p-4'
			onSubmit={(event) => {
				event.preventDefault()
				submit()
			}}
		>
			<textarea
				ref={field}
				autoFocus
				rows={2}
				spellCheck={false}
				autoCapitalize='off'
				autoCorrect='off'
				autoComplete='off'
				aria-label={t('ssh-settings.add-key-label')}
				aria-invalid={!!error}
				placeholder={t('ssh-settings.add-key-placeholder')}
				value={key}
				onChange={(event) => {
					const value = event.target.value
					setKey(value)
					// Nobody types a key out. What a paste leaves is all of it, and is told
					// straight away if it can't be one.
					const pasted = (event.nativeEvent as InputEvent).inputType === 'insertFromPaste'
					setProblem(pasted && value.trim() ? keyProblem(value) : undefined)
				}}
				onKeyDown={(event) => {
					// A key is one line, so Return adds it
					if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
						event.preventDefault()
						submit()
					}
				}}
				className={cn(
					'block max-h-40 w-full resize-none rounded-8 border-px border-white/10 bg-white/4 px-3 py-2.5 font-mono text-12 leading-normal break-all text-white/90 transition-colors placeholder:text-white/30 hover:bg-white/6 focus-visible:border-white/50 focus-visible:bg-white/10 focus-visible:outline-hidden md:border-hpx',
					error && 'border-destructive2-lightest focus-visible:border-destructive2-lightest',
				)}
			/>
			<p
				className={cn(
					'px-1 text-12 leading-snug text-white/40 contrast-more:text-white/70',
					error && 'text-destructive2-lightest contrast-more:text-destructive2-lightest',
				)}
				aria-live='polite'
			>
				{error ?? t('ssh-settings.add-key-hint')}
			</p>
			{/* Side by side and a thumb tall on a phone, the size of a dialog's own beside a pointer */}
			<div className='grid grid-cols-2 gap-2 md:flex md:justify-end'>
				<Button type='button' size='dialog' onClick={onDone}>
					{t('cancel')}
				</Button>
				<Button type='submit' size='dialog' variant='primary' disabled={!key.trim() || addKey.isPending}>
					{t('ssh-settings.add-key-submit')}
				</Button>
			</div>
		</form>
	)
}
