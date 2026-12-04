import {useSyncExternalStore} from 'react'
import {useWindowSize} from 'react-use'

/** Where the `panes` variant in index.css starts: room for two panes side by side */
export const PANES_MIN_W = 640
/** Under this width, Home uses its phone scale */
const PHONE_SCALE_BELOW_W = 640
/** Under this height Home uses its phone scale at any width */
const LOW_BELOW_H = 500
/** Under this height the logo sits beside the greeting instead of above it */
const INLINE_HEADER_BELOW_H = 600
/** Landscape under this height: the header goes inline and widgets lose their names */
const TIGHT_BELOW_H = 700
/** Where the desktop layout starts (`lg`) */
const DESKTOP_MIN_W = 1024

export type HomeFit = {
	/** Phone-size apps and widgets */
	phoneScale: boolean
	/** Short screens can have more columns, since they have fewer rows */
	low: boolean
	/** The logo beside the greeting, one line tall, instead of above it */
	inlineHeader: boolean
	/** No names under widgets, and shorter widgets at the regular scale */
	tightWidgets: boolean
}

/**
 * How Home fits a window. It answers to height as well as width: the logo,
 * greeting and Search take up the same height at any width, so on short screens
 * they tighten up to leave room for apps.
 *
 * A laptop's browser is as short as a tablet on its side, but it isn't one: at
 * desktop widths only a touchscreen tightens up, and a laptop keeps the regular
 * Home, with the logo above the greeting and names under widgets.
 */
export function homeFit({width, height, touch = false}: {width: number; height: number; touch?: boolean}): HomeFit {
	const low = height < LOW_BELOW_H
	const tight = width > height && height < TIGHT_BELOW_H && (width < DESKTOP_MIN_W || touch)
	return {
		phoneScale: width < PHONE_SCALE_BELOW_W || low,
		low,
		inlineHeader: height < INLINE_HEADER_BELOW_H || tight,
		tightWidgets: tight,
	}
}

export function useHomeFit() {
	return homeFit({...useWindowSize(), touch: useIsTouch()})
}

const TOUCH_QUERY = '(pointer: coarse)'

function subscribeTouch(onChange: () => void) {
	const query = window.matchMedia?.(TOUCH_QUERY)
	query?.addEventListener('change', onChange)
	return () => query?.removeEventListener('change', onChange)
}

const getTouch = () => window.matchMedia?.(TOUCH_QUERY).matches ?? false

/** Whether the main pointer is a finger: a tablet, not a laptop */
export function useIsTouch() {
	return useSyncExternalStore(subscribeTouch, getTouch, () => false)
}

/**
 * The most columns of cells that fit a width, then the cell and gap that fill
 * it. Cells and gaps give up some of their size before a column is lost.
 */
export function fitColumns({
	width,
	maxColumns,
	cell,
	gap,
}: {
	width: number
	maxColumns: number
	cell: {min: number; max: number}
	gap: {min: number; max: number}
}) {
	const columns = Math.min(maxColumns, Math.floor((width + gap.min) / (cell.min + gap.min)))
	if (columns < 2) return {columns: Math.max(columns, 0), cellW: cell.max, gapX: gap.max}
	const cellW = Math.min(cell.max, Math.floor((width - gap.min * (columns - 1)) / columns))
	const gapX = Math.min(gap.max, (width - columns * cellW) / (columns - 1))
	return {columns, cellW, gapX}
}

/**
 * The most rows of a height that fit, and the gap that spreads them over the
 * height. With `gapAbove`, something sits above the rows, one more gap's away.
 */
export function fitRows({
	height,
	rowH,
	gap,
	gapAbove = false,
}: {
	height: number
	rowH: number
	gap: {min: number; max: number}
	gapAbove?: boolean
}) {
	const usable = gapAbove ? height - gap.min : height
	const rows = Math.max(0, Math.floor((usable + gap.min) / (rowH + gap.min)))
	const gaps = gapAbove ? rows : rows - 1
	if (rows === 0 || gaps === 0) return {rows, gapY: gap.min}
	const gapY = Math.max(gap.min, Math.min(gap.max, (height - rows * rowH) / gaps))
	return {rows, gapY}
}

/**
 * An app icon on a phone is never bigger than this: a touch under the 60px of
 * a phone's own home screen, which leaves the grid a little more air
 */
const PHONE_ICON_MAX = 56
/** ...nor smaller than this */
const PHONE_ICON_MIN = 52
/** An app's name on a phone */
const PHONE_LABEL = 12
/** Two names side by side keep at least this between them, or read as one */
export const PHONE_LABELS_APART = 8
/** Where rows are scarce (a phone on its side) it goes down to this to keep one */
const PHONE_ICON_MIN_SCARCE = 48
/** Elsewhere it gives up no more than this much of its size for a row */
const PHONE_ICON_GIVE = 4
/** The least space left between one icon and the next in its row */
const PHONE_ICON_APART = 20
/** ...and the most, on a window wider than a phone, before the grid stops spreading */
const PHONE_ICON_APART_MAX = 36
/** Columns of apps on a phone held upright */
const PHONE_COLUMNS = 4
/** A name's line height on a phone, where rows are closer than a desktop's */
export const PHONE_LABEL_LEADING = 1.25

/**
 * A phone's four columns of apps, spaced as a phone's own home screen spaces
 * them: evenly, the screen's edge as far from the first icon as one icon is
 * from the next. (Filling the width instead puts the icons far apart and close
 * to the edges, and the grid stops reading as one block.) `width` is the
 * screen between its safe areas. Cells keep `gap` between them, and are as
 * wide as that leaves, so an icon stands in the middle of its cell and the
 * row of cells stands in the middle of the screen.
 *
 * Returns nothing when four columns can't be had with room between them: the
 * caller falls back to fitting as many as it can.
 */
export function fitPhoneColumns({width, gap}: {width: number; gap: number}) {
	const spaces = PHONE_COLUMNS + 1
	const icon = Math.max(
		PHONE_ICON_MIN,
		Math.min(PHONE_ICON_MAX, Math.floor((width - spaces * PHONE_ICON_APART) / PHONE_COLUMNS)),
	)
	const apart = Math.min(PHONE_ICON_APART_MAX, (width - PHONE_COLUMNS * icon) / spaces)
	if (apart < gap) return undefined
	const pitch = icon + apart
	return {columns: PHONE_COLUMNS, cellW: pitch - gap, gapX: gap}
}

/**
 * An app on a phone: its icon, the name under it, and how tall its cell is.
 *
 * On a desktop one size suits every window. A phone is held close and tapped
 * with a thumb, and its width decides how far apart the columns stand, so the
 * icon is sized to them: as big as leaves 20px between it and the next, up to
 * 56px. Every phone from 324px wide gets that, and a 320px one 55px. The name
 * is 12px.
 *
 * The cell around them is lean (8px above the icon, 5px to the name so that
 * it belongs to its icon and not to the row below, one tight line, 4px under
 * it), so a row of these is about as tall as a row of the 48px icons it
 * replaces, and a page holds as many. Where a row still only just misses,
 * the icon gives way a little to keep it, and all the way to its smallest on
 * a phone on its side, where a page has two rows at best. `rowsIn` is the
 * height the first page's rows have to fit in.
 */
export function fitPhoneApp({
	pitch,
	scarce,
	gap,
	rowsIn,
}: {
	/** From one column's centre to the next */
	pitch: number
	/** Rows are scarce: the icon gives way as far as it can */
	scarce: boolean
	gap: {min: number; max: number}
	rowsIn: {height: number; gapAbove?: boolean}
}) {
	const ideal = Math.max(PHONE_ICON_MIN, Math.min(PHONE_ICON_MAX, Math.round(pitch - PHONE_ICON_APART)))
	const label = PHONE_LABEL
	// Above the icon, between it and its name, the name's one line, and a
	// little under it: whatever comes next (another row, the page dots) never
	// sits right on a name, however tight the page
	const chrome = {pad: 8, gap: 5, labelH: Math.ceil(label * PHONE_LABEL_LEADING), below: 4}
	const chromeH = chrome.pad + chrome.gap + chrome.labelH + chrome.below
	const smallest = scarce ? PHONE_ICON_MIN_SCARCE : Math.max(PHONE_ICON_MIN, ideal - PHONE_ICON_GIVE)
	let icon = ideal
	const {height, gapAbove = false} = rowsIn
	const {rows} = fitRows({height, rowH: smallest + chromeH, gap, gapAbove})
	if (rows > 0) {
		// The tallest row that still fits as many (fitRows, solved for the row)
		const usable = gapAbove ? height - gap.min : height
		const tallestRow = Math.floor((usable + gap.min) / rows) - gap.min
		icon = Math.max(smallest, Math.min(icon, tallestRow - chromeH))
	}
	return {icon, label, pad: chrome.pad, gap: chrome.gap, cellH: icon + chromeH}
}
