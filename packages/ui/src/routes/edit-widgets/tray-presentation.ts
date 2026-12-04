import {createPresentation, sheetStyle, type PresentationStyle} from '@/modules/window-manager/presentation'

const clamp01 = (value: number) => Math.min(1, Math.max(0, value))

// How far Home lifts away as the widget editor comes up under it
const HOME_LIFT_PX = 20
// The selected-widgets row comes down into Home's widget row from a little below
const ROW_RISE_PX = 40

/**
 * The widget editor: its tray rises like a window, Home lifts up and away, and
 * the row of selected widgets settles where Home's own row was. On the same
 * driver and spring as the windows, so it can be reversed mid-flight the same way.
 */
const trayStyle: PresentationStyle = {
	surface: sheetStyle.surface,
	home(p, reduced) {
		const q = clamp01(p)
		if (reduced) return {transform: 'none', opacity: 1 - q}
		return {transform: `translateY(${(-HOME_LIFT_PX * q).toFixed(3)}px)`, opacity: 1 - clamp01(q / 0.6)}
	},
	accessory(p, reduced) {
		const q = clamp01(p)
		if (reduced) return {transform: 'none', opacity: q}
		return {transform: `translateY(${(ROW_RISE_PX * (1 - q)).toFixed(3)}px)`, opacity: clamp01(q / 0.5)}
	},
}

export const trayPresentation = createPresentation(trayStyle)
