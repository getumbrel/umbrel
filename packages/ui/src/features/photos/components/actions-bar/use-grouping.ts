import {useTranslation} from 'react-i18next'

import {useLibraryLevels} from '@/features/photos/components/timeline-cards/use-library-levels'
import {usePhotosView, type Zoom} from '@/features/photos/components/view-context'

// Years / months / days. In the Library they are its three levels: its years
// and its months as cards, and its photos as the grid (Days, however far out
// the grid is zoomed: the mosaic is a size of it). On every other timeline
// they are what the grid is grouped by, which below the zoom seam is always
// years however the timeline was last set; picking another there is a zoom,
// and the grid comes back up to meet it. Which of the three a page is at,
// picking another, and what the control that offers them is called: for the
// three pills and for the one that opens them where there is no room (see
// LevelMenu).
export function useGrouping() {
	const {t} = useTranslation()
	const {zoom, setZoom, grid} = usePhotosView()
	const levels = useLibraryLevels()
	return {
		value: levels.applies ? levels.level : (grid?.grouping ?? zoom),
		pick: (picked: Zoom) => {
			if (levels.applies) return levels.setLevel(picked)
			setZoom(picked)
			grid?.regroup(picked)
		},
		label: levels.applies ? t('photos-actions.level-label') : t('photos-actions.zoom-label'),
	}
}
