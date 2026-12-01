import {ChevronRight} from 'lucide-react'
import {Fragment, useCallback, useLayoutEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {getCrumbs} from '@/features/files/components/shared/path-breadcrumbs'
import {useHomeDirectoryName} from '@/features/files/hooks/use-home-directory-name'
import {useHomePath} from '@/features/files/hooks/use-home-path'
import {cn} from '@/lib/utils'

// The names on the way down to a folder or file, for a `FolderTrail`. Inside the
// account's home the way starts below home, which goes without saying; home itself,
// a drive, a network share and an app's folder are called what Files calls them.
export function folderTrailSegments(
	path: string,
	{homePath, homeName, appsName}: {homePath: string; homeName: string; appsName: string},
) {
	const names = getCrumbs(path, homePath, homeName, appsName).map((crumb) => crumb.name)
	return path.startsWith(`${homePath}/`) ? names.slice(1) : names
}

// `folderTrailSegments` for the account that is signed in
export function useFolderTrail() {
	const {t} = useTranslation()
	const homePath = useHomePath()
	const homeName = useHomeDirectoryName()
	const appsName = t('files-sidebar.apps')
	return useCallback(
		(path: string) => folderTrailSegments(path, {homePath, homeName, appsName}),
		[homePath, homeName, appsName],
	)
}

// The way down to a folder, as the Files path bar writes it: the folders above it
// dimmed, the folder itself at the end. A way too long for the row folds the folders
// in its middle into an ellipsis, the ones nearest the top first, so the first folder
// and the one just above stay in view. Short of room even then, the folder's own name
// is cut at its end.
export function FolderTrail({segments, className}: {segments: string[]; className?: string}) {
	const ref = useRef<HTMLDivElement>(null)
	const above = segments.slice(0, -1)
	// Only the folders after the first can fold: folding the first alone saves nothing
	const foldable = Math.max(above.length - 1, 0)

	// The way is laid out whole and folded one folder further until it fits, all
	// before paint, and afresh whenever the way or the room for it changes
	const [width, setWidth] = useState(0)
	const fit = `${segments.join('/')}:${width}`
	const [fitted, setFitted] = useState({fit, folded: 0})
	const folded = fitted.fit === fit ? fitted.folded : 0
	useLayoutEffect(() => {
		const row = ref.current
		if (!row) return
		const observer = new ResizeObserver(() => setWidth(row.clientWidth))
		observer.observe(row)
		return () => observer.disconnect()
	}, [])
	useLayoutEffect(() => {
		const row = ref.current
		if (row && row.scrollWidth > row.clientWidth && folded < foldable) setFitted({fit, folded: folded + 1})
	}, [fit, folded, foldable])

	const shown = folded > 0 ? [above[0], undefined, ...above.slice(1 + folded)] : above

	return (
		<div
			ref={ref}
			dir='ltr'
			title={segments.join(' / ')}
			className={cn(
				'flex min-w-0 flex-1 items-center overflow-hidden text-left text-14 -tracking-2 whitespace-nowrap',
				className,
			)}
		>
			{shown.map((segment, index) => (
				<Fragment key={index}>
					<span className='max-w-40 shrink-0 truncate text-white/40 contrast-more:text-white/70'>{segment ?? '…'}</span>
					<ChevronRight className='mx-0.5 size-3.5 shrink-0 text-white/25' strokeWidth={2.5} aria-hidden='true' />
				</Fragment>
			))}
			{/* The folder's own name gives way last, once nothing above it is left to fold */}
			<span className={folded < foldable ? 'shrink-0' : 'min-w-0 truncate'}>{segments.at(-1)}</span>
		</div>
	)
}
