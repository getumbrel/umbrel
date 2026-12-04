import {ArrowRight, Lock} from 'lucide-react'
import {useId, useRef, useState, type FormEvent} from 'react'
import {useTranslation} from 'react-i18next'
import {TbLoader} from 'react-icons/tb'

import {PasswordInput} from '@/components/ui/input'
import {useIsTouchDevice} from '@/features/files/hooks/use-is-touch-device'
import {usePhotosHidden} from '@/features/photos/components/hidden-context'
import {GhostGrid} from '@/features/photos/components/listing/empty-screen'
import type {Frame} from '@/features/photos/components/listing/surface'
import type {RouterError} from '@/trpc/trpc'

// Hidden, locked: the lock, what it wants, and the field for it, where the
// listings' other stateful screens stand (see EmptyScreen) — over the same
// ghost grid, which says nothing of what is behind it. The password is the
// account's own, checked by the server; a wrong one says so under the field
// and is selected for typing over.
export function HiddenLock({frame}: {frame: Frame}) {
	const {t} = useTranslation()
	const {unlock} = usePhotosHidden()
	const isTouch = useIsTouchDevice()
	const titleId = useId()
	const descriptionId = useId()
	const inputRef = useRef<HTMLInputElement>(null)
	const [password, setPassword] = useState('')
	const [error, setError] = useState<string>()
	const [pending, setPending] = useState(false)

	const submit = async (event: FormEvent) => {
		event.preventDefault()
		if (!password || pending) return
		setPending(true)
		setError(undefined)
		try {
			// Unlocked, this screen is gone: there is nothing to set back
			await unlock(password)
		} catch (failure) {
			const {data, message} = failure as RouterError
			setError(
				data?.code === 'UNAUTHORIZED'
					? t('photos-hidden.incorrect-password')
					: // How long to wait after too many wrong guesses, in the server's words, as the login screen shows it
						data?.code === 'TOO_MANY_REQUESTS'
						? message
						: t('photos-selection.failed'),
			)
			setPending(false)
			inputRef.current?.select()
		}
	}

	return (
		<div
			className='relative isolate flex h-full flex-col items-center justify-center p-6 text-center motion-safe:animate-in motion-safe:duration-300 motion-safe:fade-in'
			style={{paddingTop: frame.inset}}
		>
			<GhostGrid />
			<form
				onSubmit={submit}
				aria-labelledby={titleId}
				aria-describedby={descriptionId}
				className='flex w-full max-w-80 flex-col items-center'
			>
				{/* A phone on its side has the height for the words and the field,
				    and no more: the lock would push the field under the dock */}
				<span
					aria-hidden
					className='settings-edge-material mb-4 flex size-14 items-center justify-center rounded-full bg-white/6 text-white/80 phone-side:hidden'
				>
					<Lock className='size-6' strokeWidth={1.75} />
				</span>
				<h2 id={titleId} className='text-15 font-medium text-white/80'>
					{t('photos-hidden.locked-title')}
				</h2>
				<p id={descriptionId} className='mt-1 text-13 text-balance text-white/50'>
					{t('photos-hidden.locked-description')}
				</p>
				<div className='mt-5 flex w-full items-start gap-2 text-left'>
					<PasswordInput
						className='min-w-0 flex-1'
						inputRef={inputRef}
						label={t('login.password-label')}
						aria-label={t('login.password-label')}
						autoComplete='current-password'
						// A keyboard is at hand to type with; a touch screen's would
						// come up over the page before it had been read
						autoFocus={!isTouch}
						value={password}
						onValueChange={(value) => {
							setPassword(value)
							setError(undefined)
						}}
						error={error}
					/>
					{/* As tall as the field, and as round */}
					<button
						type='submit'
						aria-label={t('photos-hidden.unlock')}
						aria-busy={pending}
						disabled={!password || pending}
						className='flex size-12 shrink-0 items-center justify-center rounded-full bg-white text-black outline-hidden transition-[background-color,color,transform] duration-200 focus-visible:ring-3 focus-visible:ring-white/40 active:scale-95 disabled:bg-white/10 disabled:text-white/40'
					>
						{pending ? <TbLoader className='size-5 animate-spin' /> : <ArrowRight className='size-5' />}
					</button>
				</div>
			</form>
		</div>
	)
}
