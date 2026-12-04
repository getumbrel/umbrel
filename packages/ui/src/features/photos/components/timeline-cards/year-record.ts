// What a card reads of a year: the calendar's counts, which are always there
// and always the library's own, with whatever is known of its covers laid
// over them, and its places put into words. Pure.

import type {CalendarYear} from './calendar'
import type {YearCovers} from './cover-store'
import {placeName, storyLine} from './story'
import type {YearRecord} from './types'

export function recordOf(
	year: number,
	calendar: CalendarYear | undefined,
	covers: (YearCovers & {settled: boolean}) | undefined,
	language: string,
): YearRecord {
	const months = calendar?.months ?? []
	const count = calendar?.count ?? 0
	// What was counted at the last read, held to what the calendar counts now
	const atMost = (videos: number | undefined, limit: number) =>
		videos === undefined ? undefined : Math.min(videos, limit)
	return {
		year,
		count,
		months: months.map(({key, count}) => {
			const place = covers?.places.get(key)
			return {
				key,
				count,
				cover: covers?.picks.get(key)?.cover,
				place: place && placeName(place, language),
				videos: atMost(covers?.monthVideos?.get(key), count),
			}
		}),
		// Only months that are still there, with a cover to show
		covers: (covers?.covers ?? []).filter((key) => covers?.picks.has(key) && months.some((month) => month.key === key)),
		videos: atMost(covers?.videos, count),
		story: covers?.story && storyLine(covers.story, language),
		settled: covers?.settled ?? false,
	}
}
