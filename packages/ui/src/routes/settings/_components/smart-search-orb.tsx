import {useId} from 'react'

import {cn} from '@/lib/utils'

// Smart Search's mark: the Cmd+K orb as a still glass sphere, lit from the top left.
// Drawn in whites so it takes the tint of whatever tile it sits on. It fills more of
// its box than a glyph would, the way a sphere needs to read as one.
export function SmartSearchOrb({className}: {className?: string}) {
	const id = useId()
	const url = (name: string) => `url(#${id}${name})`
	return (
		<svg viewBox='0 0 30 30' fill='none' aria-hidden='true' className={cn('scale-[1.4] overflow-visible', className)}>
			<defs>
				<clipPath id={`${id}clip`}>
					<circle cx='15' cy='15' r='14' />
				</clipPath>
				<radialGradient
					id={`${id}body`}
					cx='0'
					cy='0'
					r='1'
					gradientUnits='userSpaceOnUse'
					gradientTransform='translate(10.5 8) scale(24)'
				>
					<stop stopColor='white' />
					<stop offset='0.38' stopColor='white' stopOpacity='0.72' />
					<stop offset='1' stopColor='white' stopOpacity='0.16' />
				</radialGradient>
				<radialGradient
					id={`${id}shade`}
					cx='0'
					cy='0'
					r='1'
					gradientUnits='userSpaceOnUse'
					gradientTransform='translate(21 23) scale(15)'
				>
					<stop stopOpacity='0.38' />
					<stop offset='1' stopOpacity='0' />
				</radialGradient>
				<linearGradient id={`${id}rim`} x1='7' y1='2' x2='23' y2='28' gradientUnits='userSpaceOnUse'>
					<stop stopColor='white' />
					<stop offset='0.55' stopColor='white' stopOpacity='0.25' />
					<stop offset='1' stopColor='white' stopOpacity='0.7' />
				</linearGradient>
				<filter id={`${id}soft`} x='-50%' y='-50%' width='200%' height='200%'>
					<feGaussianBlur stdDeviation='1.5' />
				</filter>
				<filter id={`${id}glow`} x='-50%' y='-50%' width='200%' height='200%'>
					<feGaussianBlur stdDeviation='0.8' />
				</filter>
			</defs>
			<circle cx='15' cy='15' r='14' fill={url('body')} />
			<g clipPath={url('clip')}>
				<circle cx='15' cy='15' r='14' fill={url('shade')} />
				{/* The swirl: one milky band drifting across the middle */}
				<path
					d='M1 20.5C7 15 12.5 22.5 18 17.5C22 13.8 26 15 30 11.5'
					stroke='white'
					strokeOpacity='0.6'
					strokeWidth='3'
					strokeLinecap='round'
					filter={url('soft')}
				/>
				{/* Light coming through the glass, caught on the far edge */}
				<path
					d='M26.2 17.5A11.6 11.6 0 0 1 16.5 26.5'
					stroke='white'
					strokeOpacity='0.85'
					strokeWidth='1.6'
					strokeLinecap='round'
					filter={url('glow')}
				/>
				<ellipse cx='10' cy='7.8' rx='4.6' ry='2.6' transform='rotate(-32 10 7.8)' fill='white' filter={url('glow')} />
			</g>
			<circle cx='15' cy='15' r='13.5' stroke={url('rim')} />
		</svg>
	)
}
