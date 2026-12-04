import {createContext, memo, useContext, useEffect, useRef, useState, type MouseEvent} from 'react'

import {useDevicePixelRatio} from '@/features/photos/components/listing/gpu'
import {ItemThumbnail, tintColor} from '@/features/photos/components/listing/item-thumbnail'
import {thumbSizeForSlot} from '@/features/photos/components/timeline-cards/card-rows'
import type {Cover} from '@/features/photos/components/timeline-cards/types'
import {reportMissingCover} from '@/features/photos/components/timeline-cards/use-year-record'
import {itemThumbnailUrl} from '@/features/photos/hooks/use-items'
import {cn} from '@/lib/utils'
import {useHttpUrlAuthorizer} from '@/modules/auth/http-url-authorizer'

// Whether the cards are at rest: not being scrolled past. Asked by a photo
// about to send for its large rendition, which a card flying by has no use for.
export const CardsAtRest = createContext<() => boolean>(() => true)

// Until when (performance.now()) a cover that loads is shown at once, without
// the fade from its colour: while the level it is on is itself arriving (see
// LevelStage), when a photograph coming up through its colour would be a
// second arrival inside the first.
export const CoversArriveBy = createContext(0)

// A large slot shows its 512 first and sharpens once it has stayed on screen
// this long with the list at rest
const SHARPEN_AFTER_MS = 300

// Covers found to be gone, so each is said so once: a photo whose file is
// there but cannot be drawn would otherwise be reported for as long as it
// kept being picked
const reported = new Set<string>()

// Where a cover is cropped about. A wide slot keeps little of a photo's
// height, and what matters in one (a face, a horizon) is usually above its
// middle: more so in a portrait.
export const coverPosition = (cover: Pick<Cover, 'width' | 'height'>) =>
	cover.width < cover.height ? '50% 28%' : '50% 36%'

// The photo that stands for a year or a month, filling its slot: the photo's
// own colour from the first frame, then the photo (ItemThumbnail's fade). A
// card whose cover is not known yet is a quiet surface, with no shimmer and
// nothing that looks broken. The rendition asked for is the smallest that
// covers the slot; a slot that wants the largest gets the 512 first, and the
// 1280 once it has rested on screen. A cover that changes while its card is
// on screen fades in over the one before it.
export const CardPhoto = memo(function CardPhoto({
	cover,
	width,
	height,
	className,
}: {
	cover: Cover | undefined
	// The slot, in CSS px
	width: number
	height: number
	className?: string
}) {
	const dpr = useDevicePixelRatio()
	const atRest = useContext(CardsAtRest)
	const arriveBy = useContext(CoversArriveBy)
	const wanted = cover ? thumbSizeForSlot(width * dpr, height * dpr, cover.width / Math.max(1, cover.height)) : 512
	const [sharp, setSharp] = useState(false)
	const progressive = wanted === 1280
	useEffect(() => {
		if (!progressive || sharp) return
		let timer = window.setTimeout(function sharpen() {
			if (atRest()) setSharp(true)
			else timer = window.setTimeout(sharpen, SHARPEN_AFTER_MS)
		}, SHARPEN_AFTER_MS)
		return () => window.clearTimeout(timer)
	}, [progressive, sharp, atRest])
	// The cover before this one, kept under it until this one has come in
	const [shown, setShown] = useState(cover)
	const [under, setUnder] = useState<Cover>()
	const settle = useRef(0)
	useEffect(() => () => window.clearTimeout(settle.current), [])
	if (cover?.id !== shown?.id) {
		setShown(cover)
		setUnder(cover && shown ? shown : undefined)
	}
	// A cover that would not load is asked after once more, plainly: only one
	// the server says is not there (deleted from somewhere else) is taken off
	// its card. One a slow or a broken link could not bring keeps its place.
	const authorize = useHttpUrlAuthorizer()
	const failed = (id: string) => {
		const url = authorize(itemThumbnailUrl(id, 512))
		if (!url || reported.has(id)) return
		fetch(url, {method: 'HEAD'}).then(
			(response) => {
				if (response.status !== 404 || reported.has(id)) return
				reported.add(id)
				reportMissingCover(id)
			},
			() => undefined,
		)
	}
	if (!cover) return <div className={cn('bg-white/6', className)} />
	const size = progressive && !sharp ? 512 : wanted
	return (
		<div className={cn('relative overflow-hidden', className)}>
			{under && (
				<div className='absolute inset-0' style={{['--cover-position' as string]: coverPosition(under)}}>
					<ItemThumbnail key={under.id} item={under} size={512} className={photoClass} />
				</div>
			)}
			<div className='absolute inset-0' style={{['--cover-position' as string]: coverPosition(cover)}}>
				<ItemThumbnail
					key={cover.id}
					// (Over the cover it replaces it has no colour of its own to flash through)
					item={under ? {id: cover.id} : cover}
					size={size}
					warmUntil={arriveBy}
					onLoad={
						under
							? () => {
									window.clearTimeout(settle.current)
									settle.current = window.setTimeout(() => setUnder(undefined), 400)
								}
							: undefined
					}
					onFailed={() => failed(cover.id)}
					className={photoClass}
				/>
			</div>
		</div>
	)
})

const photoClass = 'absolute inset-0 [&_img]:[object-position:var(--cover-position)]'

// What a card shows, held through a moment with nothing to show: a cover
// that has just gone (deleted, or found missing) stays on its card until the
// next one is picked, which then fades in over it. A card that has had a
// photo never goes blank.
export function useHeld<T>(value: T | undefined, same: (a: T, b: T) => boolean): T | undefined {
	const [last, setLast] = useState(value)
	if (value !== undefined && (last === undefined || !same(value, last))) setLast(value)
	return value ?? last
}

// A card gives a little under a press: it is drawn a touch smaller. At its
// very edge that takes it out from under the pointer, so the press comes down
// on the card's link, the release lands on what is around it, and the browser
// gives the click to neither. The link a press came down on is remembered,
// and a click that lands beside the card's links, where the press was, is
// that link's click. (Where the press was: one that was dragged away is not.)
const EDGE_PRESS_PX = 8
export function useEdgePress<T>() {
	const pressed = useRef<{on: T; x: number; y: number} | null>(null)
	return {
		// A pointer comes down on the card, wherever on it: on its capture
		begin: () => {
			pressed.current = null
		},
		// … and on one of its links
		down: (on: T, event: {clientX: number; clientY: number}) => {
			pressed.current = {on, x: event.clientX, y: event.clientY}
		},
		// A click on the card: the link it was for, when it landed on none
		landed: (event: MouseEvent): T | undefined => {
			const press = pressed.current
			pressed.current = null
			if (!press || (event.target as Element).closest('a')) return undefined
			return Math.hypot(event.clientX - press.x, event.clientY - press.y) <= EDGE_PRESS_PX ? press.on : undefined
		},
	}
}

// The shade a card's words stand on: the lower part of its photo darkened
// with the photo's own colour mixed into black, so it reads as the photo's
// shadow rather than as a grey film over it
export function coverScrim(tint: number | undefined) {
	const shade = `color-mix(in oklab, ${tintColor(tint) ?? '#2a2a2e'} 24%, black)`
	const at = (alpha: number) => `color-mix(in oklab, ${shade} ${alpha}%, transparent)`
	return `linear-gradient(to top, ${at(88)} 0%, ${at(66)} 32%, ${at(24)} 68%, transparent 100%)`
}

// A focus ring drawn over everything a card holds (an inset shadow of its own
// would be under its photo), in the card's own corners. The box it is drawn
// in is only there while there is a ring to draw: a box over a card's words,
// which are on a layer of their own (see cardWordsClass), needs a layer too,
// the size of the card, for every card on screen.
// - on a link that is the whole of its card
export const cardFocusClass =
	'outline-hidden focus-visible:after:pointer-events-none focus-visible:after:absolute focus-visible:after:inset-0 focus-visible:after:z-10 focus-visible:after:rounded-[inherit] focus-visible:after:shadow-[inset_0_0_0_2px_rgb(255_255_255/0.85),inset_0_0_0_4px_rgb(0_0_0/0.35)]'
// - on a card whose hero is the link the keyboard is on: round the whole card
export const cardRingClass =
	'has-[a[data-card]:focus-visible]:after:pointer-events-none has-[a[data-card]:focus-visible]:after:absolute has-[a[data-card]:focus-visible]:after:inset-0 has-[a[data-card]:focus-visible]:after:z-10 has-[a[data-card]:focus-visible]:after:rounded-[inherit] has-[a[data-card]:focus-visible]:after:shadow-[inset_0_0_0_2px_rgb(255_255_255/0.85),inset_0_0_0_4px_rgb(0_0_0/0.35)]'

// A card's words, all of them as one block: they dissolve as they go up under
// the bar, so they are never read through the bar's own title (see index.css)
export const cardWordsClass = 'umbrel-photos-card-words'
