import {motion} from 'motion/react'
import {useTranslation} from 'react-i18next'

import {IslandPill} from '@/modules/floating-island/pill'

export function MinimizedContent({count}: {count: number}) {
	const {t} = useTranslation()
	return (
		<IslandPill
			glyph={
				// The same 20px ring the other islands fill with progress, here
				// with half of it lit and turning: formatting can't say how far along it is
				<motion.svg
					className='size-5'
					viewBox='0 0 20 20'
					animate={{rotate: 360}}
					transition={{
						repeat: Infinity,
						duration: 1.0,
						ease: 'linear',
					}}
				>
					<defs>
						<linearGradient id='minimizedFormattingGradient' x1='0%' y1='0%' x2='100%' y2='100%'>
							<stop offset='0%' stopColor='hsl(var(--color-brand))' />
							<stop offset='100%' stopColor='hsl(var(--color-brand-lightest))' />
						</linearGradient>
					</defs>
					{/* Background circle */}
					<circle cx='10' cy='10' r='9' stroke='rgba(255, 255, 255, 0.2)' strokeWidth='2' fill='none' />
					{/* Progress arc */}
					<circle
						cx='10'
						cy='10'
						r='9'
						stroke='url(#minimizedFormattingGradient)'
						strokeWidth='2'
						fill='none'
						strokeDasharray='28.27 28.27'
						strokeLinecap='round'
					/>
				</motion.svg>
			}
			label={t('files-formatting-island.formatting')}
			detail={count}
		/>
	)
}
