import {useEffect, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {Spinner} from '@/components/ui/loading'

// How long a gate's check may take before a spinner says something is happening
const SPINNER_AFTER_MS = 600

/**
 * What a guard shows while it asks umbreld whether it may show its page
 * (signed in? storage mounted? an account set up?). Nothing over the wallpaper
 * at first, since the answer usually takes tens of milliseconds, then only a
 * spinner if it is slow. Never a cover: a black one here put a black screen
 * between the wallpaper painted at load and the page on every slow load.
 */
export function GateLoading({label}: {label?: string}) {
	const {t} = useTranslation()
	const [slow, setSlow] = useState(false)
	useEffect(() => {
		const timeout = setTimeout(() => setSlow(true), SPINNER_AFTER_MS)
		return () => clearTimeout(timeout)
	}, [])
	if (!slow) return null
	return (
		<div
			role='status'
			aria-label={label ?? t('loading')}
			className='fixed inset-0 z-50 flex animate-in items-center justify-center duration-700 fade-in'
		>
			<Spinner />
		</div>
	)
}
