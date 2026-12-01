import type {RouterOutput} from '@/trpc/trpc'

export type SearchKind = keyof RouterOutput['search']['indexing']['progress']

// One family of marks for the kinds of work Smart Search does: the same viewfinder
// corners around what is being looked for. Drawn on lucide's 24 grid with close to
// its stroke, so they sit beside lucide icons.
const GLYPHS: Record<SearchKind, React.ReactNode> = {
	// A sheet of small pictures
	previews: (
		<>
			<rect x='7.5' y='7.5' width='3.6' height='3.6' rx='0.9' />
			<rect x='12.9' y='7.5' width='3.6' height='3.6' rx='0.9' />
			<rect x='7.5' y='12.9' width='3.6' height='3.6' rx='0.9' />
			<rect x='12.9' y='12.9' width='3.6' height='3.6' rx='0.9' />
		</>
	),
	// A landscape: a ridge under a sun
	embedding: (
		<>
			<path d='m7 16 3.4-4.6 2.5 3.1 1.7-1.9L17 16' />
			<circle cx='15.2' cy='8.6' r='1.1' />
		</>
	),
	faces: (
		<>
			<path d='M8.5 14s1.3 2 3.5 2 3.5-2 3.5-2' />
			<path d='M9 9.5h.01' />
			<path d='M15 9.5h.01' />
		</>
	),
	text: (
		<>
			<path d='M7.5 8.5h9' />
			<path d='M7.5 12h9' />
			<path d='M7.5 15.5h5' />
		</>
	),
	// A waveform
	speech: (
		<>
			<path d='M7.5 11v2' />
			<path d='M10.5 8.5v7' />
			<path d='M13.5 10v4' />
			<path d='M16.5 11.25v1.5' />
		</>
	),
}

export function SearchKindIcon({kind, className}: {kind: SearchKind; className?: string}) {
	return (
		<svg
			viewBox='0 0 24 24'
			fill='none'
			stroke='currentColor'
			strokeWidth='1.6'
			strokeLinecap='round'
			strokeLinejoin='round'
			aria-hidden='true'
			className={className}
		>
			<path d='M3 7V5a2 2 0 0 1 2-2h2' />
			<path d='M17 3h2a2 2 0 0 1 2 2v2' />
			<path d='M21 17v2a2 2 0 0 1-2 2h-2' />
			<path d='M7 21H5a2 2 0 0 1-2-2v-2' />
			{GLYPHS[kind]}
		</svg>
	)
}

const RADIUS = 9
const CIRCUMFERENCE = 2 * Math.PI * RADIUS

// A ring that fills as work is done, and closes into a tick when none is left.
// `quiet` dims the filled part, for work that is waiting its turn.
export function ProgressRing({fraction, quiet, className}: {fraction: number; quiet?: boolean; className?: string}) {
	const done = fraction >= 1
	return (
		<svg viewBox='0 0 24 24' fill='none' aria-hidden='true' className={className}>
			<circle cx='12' cy='12' r={RADIUS} stroke='currentColor' strokeOpacity={done ? 0 : 0.14} strokeWidth='2.5' />
			<circle
				cx='12'
				cy='12'
				r={RADIUS}
				stroke='currentColor'
				strokeOpacity={done ? 0 : quiet ? 0.45 : 1}
				strokeWidth='2.5'
				strokeLinecap='round'
				strokeDasharray={CIRCUMFERENCE}
				// Never quite empty: a ring with nothing on it reads as a radio button
				strokeDashoffset={CIRCUMFERENCE * (1 - Math.max(fraction, 0.02))}
				transform='rotate(-90 12 12)'
				className='transition-[stroke-dashoffset,stroke-opacity] duration-700 ease-out motion-reduce:transition-none'
			/>
			<circle
				cx='12'
				cy='12'
				r='10'
				fill='currentColor'
				className='origin-center transition-[opacity,scale] duration-300 ease-out motion-reduce:transition-none'
				style={{opacity: done ? 1 : 0, scale: done ? 1 : 0.6}}
			/>
			<path
				d='m8 12.4 2.7 2.7L16.2 9.5'
				stroke='black'
				strokeOpacity='0.85'
				strokeWidth='2'
				strokeLinecap='round'
				strokeLinejoin='round'
				className='transition-opacity delay-75 duration-200 motion-reduce:transition-none'
				style={{opacity: done ? 1 : 0}}
			/>
		</svg>
	)
}
