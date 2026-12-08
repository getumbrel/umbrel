import {useEffect, useMemo, useState} from 'react'

import {PersonAvatar} from '@/features/photos/components/people/person-avatar'
import {usePersonFaces, type PersonFace} from '@/features/photos/components/people/person-faces'
import {cn} from '@/lib/utils'

// How long a face is looked at before the next, and how long one takes to
// give way to it: long enough to know a face, quick enough that a few are
// seen in the time a name is typed
const HOLD_MS = 900
const TURN_MS = 300
// When the looking stops, the cover is back this soon
const BACK_MS = 240
const TURN_EASE = 'cubic-bezier(0.4, 0, 0.2, 1)'

// Someone with no name yet is known by one face, their cover, which is not
// always enough to say who they are. While they are being looked at (the
// pointer resting on them, a name being typed under them) their circle goes
// through more of their faces, from photos far apart, one giving way to the
// next: by the time a name is typed it is known whose it is.
//
// Laid over the circle it belongs to, which goes on showing the cover
// beneath: nothing here is seen until a face is ready to be, and when the
// looking stops this fades and the cover is what is left. Each face is framed
// as the cover is (see PersonAvatar), so the eyes hold their place while the
// photo around them changes. Nothing moves, one picture fades into another,
// so it is the same with reduced motion.
export function FaceFlick({
	person,
	active,
	size,
	className,
}: {
	person: {id: string; cover: PersonFace; count?: number}
	// Whether they are being looked at
	active: boolean
	// As PersonAvatar's: how many px the circle is expected to cover
	size: number
	className?: string
}) {
	// Asked for when first looked at, and kept: the next look begins at once
	const [asked, setAsked] = useState(active)
	if (active && !asked) setAsked(true)
	const faces = usePersonFaces(person, {enabled: asked})
	// The round they are shown in: from the cover through the others and back to it
	const round = useMemo(() => (faces && faces.length > 0 ? [person.cover, ...faces] : undefined), [faces, person.cover])
	// Kept while it fades, then taken away: the next look starts from the cover
	const [shown, setShown] = useState(active)
	if (active && !shown) setShown(true)
	useEffect(() => {
		if (active || !shown) return
		const back = setTimeout(() => setShown(false), BACK_MS)
		return () => clearTimeout(back)
	}, [active, shown])

	if (!round || !shown) return null
	return (
		<span
			aria-hidden
			className={cn(
				'pointer-events-none absolute inset-0 overflow-hidden rounded-full transition-opacity ease-out',
				active ? 'opacity-100' : 'opacity-0',
				className,
			)}
			style={{transitionDuration: `${BACK_MS}ms`}}
		>
			<Round
				// Other faces are another round
				key={round.map((face) => face.itemId).join()}
				round={round}
				active={active}
				size={size}
				hold={HOLD_MS}
				turn={TURN_MS}
			/>
		</span>
	)
}

const NOTHING: ReadonlySet<number> = new Set()

// Two faces at a time: the one on show and, under it, the one that comes
// next, there before it is needed. A turn is the one on show fading from
// over the next, and is only taken once both are there to be seen: a face
// never gives way to an empty circle. (One that can't be had is seen through
// to the cover beneath, and passed over at the usual pace.)
function Round({
	round,
	active,
	size,
	hold,
	turn,
}: {
	round: readonly PersonFace[]
	active: boolean
	size: number
	hold: number
	turn: number
}) {
	// How many turns have been taken. The face on show is this far round, the
	// next one further: each is known by its place in the turns, not in the
	// round, so that a face come round again is a face newly put there
	const [turns, setTurns] = useState(0)
	const [turning, setTurning] = useState(false)
	const [loaded, setLoaded] = useState(NOTHING)
	const ready = loaded.has(turns) && loaded.has(turns + 1)
	const arrived = (place: number) => setLoaded((before) => (before.has(place) ? before : new Set(before).add(place)))

	useEffect(() => {
		if (!active || !ready || turning) return
		// The cover has been looked at already: the first face comes as soon as it can
		const held = setTimeout(() => setTurning(true), turns === 0 ? 0 : hold)
		return () => clearTimeout(held)
	}, [active, ready, turning, turns, hold])
	useEffect(() => {
		if (!turning) return
		const turned = setTimeout(() => {
			setTurns(turns + 1)
			setTurning(false)
			// (The one that went is no longer here to have loaded)
			setLoaded((before) => new Set([...before].filter((place) => place > turns)))
		}, turn)
		return () => clearTimeout(turned)
	}, [turning, turns, turn])

	return [turns + 1, turns].map((place, layer) => (
		<PersonAvatar
			key={place}
			person={{cover: round[place % round.length]}}
			size={size}
			fluid
			bare
			onLoad={() => arrived(place)}
			onError={() => arrived(place)}
			className='absolute inset-0 size-full'
			style={{
				zIndex: layer + 1,
				opacity: layer === 1 && turning ? 0 : 1,
				transition: turn > 0 ? `opacity ${turn}ms ${TURN_EASE}` : undefined,
			}}
		/>
	))
}
