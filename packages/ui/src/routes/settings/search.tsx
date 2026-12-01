import {ChevronRight, Minus, Plus} from 'lucide-react'
import {AnimatePresence, motion} from 'motion/react'
import {Fragment, useLayoutEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {useDrawerOrDialog} from '@/components/ui/drawer-or-dialog'
import {toast} from '@/components/ui/toast'
import {MiniBrowser} from '@/features/files/components/mini-browser'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {useHomePath} from '@/features/files/hooks/use-home-path'
import {cn} from '@/lib/utils'
import {ProgressRing, SearchKindIcon, type SearchKind} from '@/routes/settings/_components/search-marks'
import {useSettingsDialogProps} from '@/routes/settings/_components/shared'
import {trpcReact} from '@/trpc/trpc'
import {cmdOrCtrl} from '@/utils/misc'

// The kinds of work, in the order a file goes through them
const KINDS = ['previews', 'embedding', 'faces', 'text', 'speech'] as const satisfies readonly SearchKind[]

// How often the counts are asked again while the page is open
const COUNT_EVERY_MS = 5000

// A count can run ahead of its total between two readings of it
const done = ({completed, total}: {completed: number; total: number}) => Math.min(completed, total)

export default function SearchDrawerOrDialog() {
	const {t, i18n} = useTranslation()
	const dialogProps = useSettingsDialogProps()
	const {Root, Content, Header, Title, Description, Scroller} = useDrawerOrDialog()
	// The account's home root: /Home for the owner, /Users/<slug> for members
	const homePath = useHomePath()
	const [pickerOpen, setPickerOpen] = useState(false)

	const utils = trpcReact.useUtils()
	const statusQ = trpcReact.search.status.useQuery(undefined, {refetchInterval: COUNT_EVERY_MS})
	// Counted again for as long as the page is open: work can start at any time
	// (a file added, a folder taken off the list), and nothing says when it does
	const indexingQ = trpcReact.search.indexing.useQuery(undefined, {staleTime: 0, refetchInterval: COUNT_EVERY_MS})
	const excludedQ = trpcReact.search.excludedFolders.useQuery()
	const setExcluded = trpcReact.search.setExcludedFolders.useMutation({
		onSuccess: (folders) => {
			utils.search.excludedFolders.setData(undefined, folders)
			// What a folder holds is counted off, or is to be read again
			void utils.search.indexing.invalidate()
		},
		onError: () => toast.error(t('settings.search.excluded.failed'), {area: 'settings'}),
	})

	const status = statusQ.data
	const indexing = indexingQ.data
	const excluded = excludedQ.data ?? []
	// A device that cannot run the models only makes previews
	const namesOnly = status?.available === false && status.reason === 'unsupported-device'
	const kinds: readonly SearchKind[] = namesOnly ? KINDS.slice(0, 1) : KINDS

	const number = (n: number) => new Intl.NumberFormat(i18n.language).format(n)
	const percent = (fraction: number) => new Intl.NumberFormat(i18n.language, {style: 'percent'}).format(fraction)

	const total = indexing ? kinds.reduce((sum, kind) => sum + indexing.progress[kind].total, 0) : 0
	const completed = indexing ? kinds.reduce((sum, kind) => sum + done(indexing.progress[kind]), 0) : 0
	const working = completed < total
	// Whole, rounded down, and never 100 while something is left
	const overall = total > 0 ? Math.min(Math.floor((completed * 100) / total), working ? 99 : 100) : 100

	// What Search is doing, in a line, and whether it is getting on with it
	let line: string | undefined
	let held = false
	if (status && indexing) {
		if (namesOnly) line = t('search.names-only')
		else if (!status.available && status.reason === 'starting')
			[line, held] = [t('settings.search.status.starting'), true]
		else if (!status.available) [line, held] = [t('settings.search.status.error'), true]
		else if (!indexing.enabled) [line, held] = [t('settings.search.status.off'), true]
		else if (status.indexing.waitingForMemory) [line, held] = [t('settings.search.status.waiting'), true]
		else if (working) line = t('settings.search.status.analyzing')
		else line = t('settings.search.status.done')
	} else if (statusQ.isError || indexingQ.isError) {
		// Asking failed: said so, rather than left looking as if it were still asking
		line = t('settings.search.status.error')
	}

	// The kind being worked on is the first that isn't finished. One further down that
	// hasn't been begun is waiting its turn.
	const current = indexing && kinds.find((kind) => done(indexing.progress[kind]) < indexing.progress[kind].total)

	return (
		<Root {...dialogProps}>
			<Content
				// Opening lands on the page, not on the first folder's remove button
				onOpenAutoFocus={(event) => {
					event.preventDefault()
					if (event.currentTarget instanceof HTMLElement) event.currentTarget.focus()
				}}
			>
				<Header>
					<Title>{t('settings.search')}</Title>
					<Description>
						{namesOnly
							? t('settings.search.page-description.names-only')
							: window.matchMedia('(pointer: coarse)').matches
								? t('settings.search.page-description.touch')
								: t('settings.search.page-description', {shortcut: `${cmdOrCtrl()}K`})}
					</Description>
				</Header>
				<Scroller>
					<div className='flex flex-col gap-6'>
						{/* How far along the work is, and each kind of it */}
						<section className='overflow-hidden rounded-12 bg-white/6'>
							<div className='flex items-baseline gap-3 px-4 pt-4 pb-3.5'>
								<h3 className='min-w-0 flex-1 text-15 leading-tight font-medium -tracking-2'>
									{line ?? t('settings.search.status.loading')}
								</h3>
								{indexing && working && (
									<span className='shrink-0 text-15 leading-tight font-medium -tracking-2 text-white/45 tabular-nums'>
										{percent(overall / 100)}
									</span>
								)}
							</div>
							{/* The overall bar is the rule under that line */}
							<div
								role='progressbar'
								aria-label={t('settings.search')}
								aria-valuemin={0}
								aria-valuemax={100}
								aria-valuenow={indexing ? overall : undefined}
								className='h-px bg-white/8 contrast-more:bg-white/30'
							>
								<div
									className={cn(
										'h-px origin-left bg-white transition-[scale,opacity] duration-700 ease-out motion-reduce:transition-none',
										held && 'bg-white/50',
									)}
									style={{scale: `${indexing && working ? overall / 100 : 1} 1`, opacity: indexing && working ? 1 : 0}}
								/>
							</div>
							{indexing && (
								<ul className='pb-1.5'>
									{kinds.map((kind) => {
										const count = indexing.progress[kind]
										const finished = done(count) >= count.total
										const waiting = (!finished && kind !== current && done(count) === 0) || (held && count.total === 0)
										return (
											<li key={kind} className='flex h-11 items-center gap-3 px-4'>
												<SearchKindIcon
													kind={kind}
													className={cn(
														'size-5 shrink-0 text-white/70 transition-colors',
														waiting && 'text-white/30 contrast-more:text-white/70',
													)}
												/>
												<span
													className={cn(
														'min-w-0 flex-1 truncate text-14 -tracking-2 transition-colors',
														waiting && 'text-white/45 contrast-more:text-white',
													)}
												>
													{t(`settings.search.kind.${kind}`)}
												</span>
												{count.total > 0 && (
													<span
														className={cn(
															'shrink-0 text-12 tabular-nums transition-colors',
															finished ? 'text-white/30' : 'text-white/40',
															'contrast-more:text-white/70',
														)}
													>
														{finished
															? number(count.total)
															: waiting
																? t('settings.search.waiting')
																: t('settings.search.count', {
																		completed: number(done(count)),
																		total: number(count.total),
																	})}
													</span>
												)}
												<ProgressRing
													// Nothing counted yet is not begun while Search is held up, and nothing to do otherwise
													fraction={count.total > 0 ? done(count) / count.total : held ? 0 : 1}
													quiet={held || waiting}
													className={cn('size-4 shrink-0', finished && !waiting ? 'text-white/30' : 'text-white')}
												/>
											</li>
										)
									})}
								</ul>
							)}
						</section>

						{/* The folders the account has left out */}
						<section className='flex flex-col gap-3'>
							<div className='px-1'>
								<h3 className='text-15 leading-tight font-medium -tracking-2'>{t('settings.search.excluded.title')}</h3>
								<p className='mt-1 text-13 leading-snug text-white/50'>{t('settings.search.excluded.description')}</p>
							</div>
							<div className='overflow-hidden rounded-12 bg-white/6'>
								<AnimatePresence initial={false}>
									{excluded.map((path) => {
										const segments = (path.startsWith(`${homePath}/`) ? path.slice(homePath.length + 1) : path)
											.split('/')
											.filter(Boolean)
										const name = segments.at(-1) ?? path
										return (
											<motion.div
												key={path}
												initial={{opacity: 0, height: 0}}
												animate={{opacity: 1, height: 'auto'}}
												exit={{opacity: 0, height: 0}}
												transition={{duration: 0.2, ease: [0.22, 1, 0.36, 1]}}
												className='overflow-hidden'
											>
												<div className='flex h-12 items-center gap-3 border-b border-white/6 pr-2.5 pl-4'>
													<FileItemIcon
														item={{path, name, type: 'directory', modified: 0, size: 0, operations: []}}
														className='size-6 shrink-0'
													/>
													<FolderTrail segments={segments} />
													<button
														type='button'
														onClick={() => setExcluded.mutate({paths: excluded.filter((other) => other !== path)})}
														disabled={setExcluded.isPending}
														aria-label={t('settings.search.excluded.remove', {name})}
														className='group flex size-7 shrink-0 items-center justify-center rounded-full outline-hidden disabled:opacity-50'
													>
														<span className='flex size-[18px] items-center justify-center rounded-full bg-white/10 text-white/60 transition-colors group-hover:bg-destructive2 group-hover:text-white group-focus-visible:bg-white/25 group-focus-visible:text-white'>
															<Minus className='size-3' strokeWidth={2.5} />
														</span>
													</button>
												</div>
											</motion.div>
										)
									})}
								</AnimatePresence>
								<button
									type='button'
									onClick={() => setPickerOpen(true)}
									disabled={!excludedQ.data || setExcluded.isPending}
									className='flex h-12 w-full items-center gap-3 px-4 text-left text-14 -tracking-2 text-white/70 outline-hidden transition-colors hover:bg-white/4 hover:text-white focus-visible:bg-white/6 focus-visible:text-white disabled:opacity-50'
								>
									<span className='flex size-6 shrink-0 items-center justify-center'>
										<Plus className='size-[18px]' strokeWidth={1.75} />
									</span>
									{t('settings.search.excluded.add')}
								</button>
							</div>
						</section>
					</div>
				</Scroller>
				<MiniBrowser
					open={pickerOpen}
					onOpenChange={setPickerOpen}
					rootPath={homePath}
					preselectOnOpen={false}
					selectionMode='folders'
					disabledPaths={[homePath, ...excluded]}
					title={t('settings.search.excluded.picker-title')}
					onSelect={(path) => {
						setExcluded.mutate({paths: [...excluded, path]})
						setPickerOpen(false)
					}}
				/>
			</Content>
		</Root>
	)
}

// The way down to a folder from the account's home, as the Files path bar writes it:
// the folders above it dimmed, the folder itself at the end. A way too long for the
// row folds the folders in its middle into an ellipsis, the ones nearest the top
// first, so the first folder and the one just above stay in view. Short of room even
// then, the folder's own name is cut at its end.
function FolderTrail({segments}: {segments: string[]}) {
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
			className='flex min-w-0 flex-1 items-center overflow-hidden text-left text-14 -tracking-2 whitespace-nowrap'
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
