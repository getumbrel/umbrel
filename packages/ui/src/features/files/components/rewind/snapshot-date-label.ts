import {formatDistanceToNowStrict, isSameDay, isSameMonth, isToday, isYesterday, startOfDay, subDays} from 'date-fns'

import type {RewindBackup as Backup} from '@/features/files/hooks/use-rewind'
import {formatFilesystemDate} from '@/features/files/utils/format-filesystem-date'
import {languageCodeToDateLocale} from '@/utils/date-time'
import {t} from '@/utils/i18n'
import type {SupportedLanguageCode} from '@/utils/language'

// "3 hours ago", "12 days ago"
export function getSnapshotAgeLabel(backup: Backup | undefined, lang: SupportedLanguageCode): string {
	if (!backup || backup.id === 'current') return ''
	try {
		return formatDistanceToNowStrict(backup.time, {addSuffix: true, locale: languageCodeToDateLocale[lang]})
	} catch {
		return ''
	}
}

// What a card's label says. The first backup of a day carries the date and the
// rest of that day their time, so a row of cards reads in order (Dec 3, Dec 4,
// 4:15 AM, 5:15 AM) and no two in view say the same thing.
export function getSnapshotStickerLabel(index: number, backups: Backup[], lang: SupportedLanguageCode): string {
	const backup = backups[index]
	if (!backup) return ''
	if (backup.id === 'current') return t('rewind.now')
	const date = new Date(backup.time)
	const previous = backups[index - 1]
	const laterInItsDay = !!previous && isSameDay(previous.time, backup.time)
	try {
		if (laterInItsDay) return new Intl.DateTimeFormat(lang, {hour: 'numeric', minute: '2-digit'}).format(date)
		const sameYear = date.getFullYear() === new Date().getFullYear()
		return new Intl.DateTimeFormat(lang, {
			month: 'short',
			day: 'numeric',
			...(sameYear ? {} : {year: 'numeric'}),
		}).format(date)
	} catch {
		return formatFilesystemDate(backup.time, lang)
	}
}

export type TimelineMark = {
	index: number
	// How far apart this backup sits from the one before it: backups of one day
	// stand close, a new day opens a gap, a new month a wider one
	gap: 1 | 2 | 3
	// What is written beneath, where a day or a month begins
	label?: string
	// Month names give way last, then days, when labels would collide
	weight: 0 | 1 | 2 | 3
}

export function getTimelineMarks(backups: Backup[], lang: SupportedLanguageCode): TimelineMark[] {
	const month = new Intl.DateTimeFormat(lang, {month: 'short'})
	const monthYear = new Intl.DateTimeFormat(lang, {month: 'short', year: 'numeric'})
	const weekday = new Intl.DateTimeFormat(lang, {weekday: 'short'})
	const dayOfMonth = new Intl.DateTimeFormat(lang, {day: 'numeric'})
	const thisYear = new Date().getFullYear()
	// The last week is told in weekdays, as people speak of it; before that, in dates
	const weekAgo = startOfDay(subDays(new Date(), 6)).getTime()
	return backups.map((backup, index) => {
		const previous = backups[index - 1]
		if (backup.id === 'current') return {index, gap: 3, label: t('rewind.now'), weight: 3}
		const date = new Date(backup.time)
		const newMonth = !previous || !isSameMonth(previous.time, backup.time)
		const newDay = !previous || !isSameDay(previous.time, backup.time)
		// Today and Yesterday are long words: they are given the room of a month's start
		if (newDay && isToday(date)) return {index, gap: index === 0 ? 1 : 3, label: t('rewind.today'), weight: 2}
		if (newDay && isYesterday(date)) return {index, gap: index === 0 ? 1 : 3, label: t('rewind.yesterday'), weight: 2}
		if (newDay && backup.time >= weekAgo)
			return {index, gap: index === 0 ? 1 : 2, label: weekday.format(date), weight: 1}
		if (newMonth) {
			const label = date.getFullYear() === thisYear ? month.format(date) : monthYear.format(date)
			return {index, gap: index === 0 ? 1 : 3, label, weight: 2}
		}
		if (newDay) return {index, gap: 2, label: dayOfMonth.format(date), weight: 1}
		return {index, gap: 1, weight: 0}
	})
}

// The date Rewind is showing, in full: "Tuesday, December 1 at 9:14 AM"
export function getSnapshotTitle(backup: Backup | undefined, lang: SupportedLanguageCode): string {
	if (!backup || backup.id === 'current') return t('rewind.now')
	const date = new Date(backup.time)
	try {
		return new Intl.DateTimeFormat(lang, {
			weekday: 'long',
			month: 'long',
			day: 'numeric',
			...(date.getFullYear() === new Date().getFullYear() ? {} : {year: 'numeric'}),
			hour: 'numeric',
			minute: '2-digit',
		}).format(date)
	} catch {
		return formatFilesystemDate(backup.time, lang)
	}
}

// The same, said shortly, for the bubble that rides the ruler: "Tue, Dec 1, 9:14 AM"
export function getSnapshotShortTitle(backup: Backup | undefined, lang: SupportedLanguageCode): string {
	if (!backup || backup.id === 'current') return t('rewind.now')
	const date = new Date(backup.time)
	try {
		const sameYear = date.getFullYear() === new Date().getFullYear()
		return new Intl.DateTimeFormat(lang, {
			...(sameYear ? {weekday: 'short'} : {year: 'numeric'}),
			month: 'short',
			day: 'numeric',
			hour: 'numeric',
			minute: '2-digit',
		}).format(date)
	} catch {
		return formatFilesystemDate(backup.time, lang)
	}
}

// Where each day's backups begin, for stepping a day at a time
export function getDayStarts(backups: Backup[]): number[] {
	return backups.flatMap((backup, index) => {
		const previous = backups[index - 1]
		return !previous || backup.id === 'current' || !isSameDay(previous.time, backup.time) ? [index] : []
	})
}
