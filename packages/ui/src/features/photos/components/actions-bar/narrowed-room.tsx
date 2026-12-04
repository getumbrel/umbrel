import {ChevronDown, Eye, Lock} from 'lucide-react'
import {useLayoutEffect, useRef, useState, type ReactNode, type RefObject} from 'react'
import {useTranslation} from 'react-i18next'

import {PillButton} from '@/components/ui/edge-controls'
import {GroupingPills} from '@/features/photos/components/actions-bar/grouping'
import {levelChevronClass, levelPillClass} from '@/features/photos/components/actions-bar/level-menu'
import {TIMELINE_TRACK_FROM} from '@/features/photos/components/actions-bar/zoom-slider'
import {cn} from '@/lib/utils'
import {useBreakpoint} from '@/utils/tw'

// How the desktop bar stands while Hidden is narrowed to one of the hidden
// people. "Stop hiding…" joins it then (see StopHidingAction) and their name
// the line under the date, and below the widest windows the bar has not the
// room for both beside everything else whole: left alone, the grouping would
// be squeezed until its words were cut mid-letter. So what was there makes
// room, the least missed first:
//
//   1. the grouping folds into one pill with a menu (see Grouping),
//   2. the grid zoom gives up its track, down to − and +,
//   3. the search field draws in a little, while it is still a field,
//   4. then rests as its glyph, as it does in a narrower window,
//   5. "Stop hiding…" is its glyph, with its words in a tooltip,
//   6. and so is Lock.
//
// Which of these it takes is asked of the controls themselves: `sizer` is
// each of them in every form, laid out unseen, so the answer holds for any
// language and any text size (as SelectionActions asks of its labels). The
// date is counted at the longest it gets, a day's ("Wed, September 23,
// 2026"), whatever the grid is grouped by: a control that changed its form as
// the date scrolled by, or under the pointer that had just picked "Days" in
// it, would be worse than a little room unused. The name is given what fits
// under a date that long, and whatever the bar has over.
const DATE = 212
const NAME = 64
const NAME_AT_MOST = 192
// The search at rest: the field from xl, its glyph below (see SearchPill),
// and the least the field can be and still read as one
const SEARCH = 184
const SEARCH_AT_LEAST = 120
const SEARCH_GLYPH = 44

export type NarrowedRoom = {
	// 0: everything whole. 1 to 6: as numbered above, each with the ones before it
	level: 0 | 1 | 2 | 3 | 4 | 5 | 6
	// How wide the search rests, in pixels, where that is not its own to say
	search?: number
	// How wide their name may be on the line under the date, in pixels
	name: number
}

export function useNarrowedRoom(
	bar: RefObject<HTMLElement | null>,
	narrowed: boolean,
): {room: NarrowedRoom; sizer: ReactNode} {
	const {t} = useTranslation()
	const breakpoint = useBreakpoint()
	// (The search is a field from xl: see SearchPill)
	const wide = breakpoint === 'xl' || breakpoint === '2xl'
	const sizer = useRef<HTMLDivElement>(null)
	const [room, setRoom] = useState<NarrowedRoom>({level: 0, name: NAME_AT_MOST})
	useLayoutEffect(() => {
		const forms = sizer.current
		const within = bar.current
		if (!narrowed || !forms || !within) return
		const measure = () => {
			const widest = (form: string) =>
				Math.max(
					0,
					...[...forms.querySelectorAll(`[data-form="${form}"]`)].map((el) => el.getBoundingClientRect().width),
				)
			const gap = parseFloat(getComputedStyle(forms).columnGap) || 0
			const style = getComputedStyle(within)
			const has = within.clientWidth - parseFloat(style.paddingLeft) - parseFloat(style.paddingRight)
			const [pills, menu, steps, stop, glyph, lock] = ['pills', 'menu', 'steps', 'stop', 'glyph', 'lock'].map(widest)
			// (The track is only ever there in a bar this wide: see ZoomSlider)
			const slider = has >= TIMELINE_TRACK_FROM ? widest('slider') : steps!
			const search = wide ? SEARCH : SEARCH_GLYPH
			// The date and the bar's gap after it, then the grouping, the zoom,
			// "Stop hiding…", Lock and the search, with a gap between each
			const fixed = DATE + (parseFloat(style.columnGap) || 0) + 4 * gap
			const needs = [
				fixed + pills! + slider + stop! + lock! + search,
				fixed + menu! + slider + stop! + lock! + search,
				fixed + menu! + steps! + stop! + lock! + search,
				fixed + menu! + steps! + stop! + lock! + (wide ? SEARCH_AT_LEAST : SEARCH_GLYPH),
				fixed + menu! + steps! + stop! + lock! + SEARCH_GLYPH,
				fixed + menu! + steps! + glyph! + lock! + SEARCH_GLYPH,
				fixed + menu! + steps! + glyph! + glyph! + SEARCH_GLYPH,
			]
			const fits = needs.findIndex((need) => need <= has)
			const level = (fits === -1 ? needs.length - 1 : fits) as NarrowedRoom['level']
			// A field drawn in is as wide as what is left for it
			const drawnIn = level === 3 && wide
			const rests = level < 3 ? undefined : drawnIn ? Math.floor(SEARCH - (needs[2]! - has)) : SEARCH_GLYPH
			const name = Math.round(Math.min(NAME_AT_MOST, NAME + (drawnIn ? 0 : Math.max(0, has - needs[level]!))))
			setRoom((was) =>
				was.level === level && was.name === name && was.search === rests ? was : {level, name, search: rests},
			)
		}
		measure()
		const observer = new ResizeObserver(measure)
		observer.observe(forms)
		observer.observe(within)
		return () => observer.disconnect()
	}, [narrowed, wide, bar])

	return {
		// Nobody picked, nothing has to give. (The name keeps the room it had while it rolls off the line.)
		room: narrowed ? room : {level: 0, name: room.name},
		sizer: narrowed && (
			<div ref={sizer} inert aria-hidden className='invisible absolute end-0 top-0 flex w-max items-center gap-2'>
				<div data-form='pills'>
					<GroupingPills />
				</div>
				{/* (As wide as the longest of the three it may have to name) */}
				{(['days', 'months', 'years'] as const).map((grouping) => (
					<div key={grouping} data-form='menu'>
						<GroupingMenuFace>{t(`photos-actions.zoom.${grouping}`)}</GroupingMenuFace>
					</div>
				))}
				<div data-form='slider' className='flex h-11 gap-1 p-1.5'>
					<span className='size-8' />
					<span className='w-24' />
					<span className='size-8' />
				</div>
				<div data-form='steps' className='flex h-11 gap-1 p-1.5'>
					<span className='size-8' />
					<span className='size-8' />
				</div>
				<div data-form='stop'>
					<PillButton icon={Eye} className='whitespace-nowrap'>
						{t('photos-people.stop-hiding-ellipsis')}
					</PillButton>
				</div>
				<div data-form='glyph'>
					<PillButton icon={Eye} />
				</div>
				<div data-form='lock'>
					<PillButton icon={Lock}>{t('photos-hidden.lock')}</PillButton>
				</div>
			</div>
		),
	}
}

// The grouping's one pill as it stands in the bar (see LevelMenu, which
// draws the same): here only to be measured
function GroupingMenuFace({children}: {children: ReactNode}) {
	return (
		<PillButton className={cn(levelPillClass, 'whitespace-nowrap')}>
			{children}
			<ChevronDown className={levelChevronClass} />
		</PillButton>
	)
}
