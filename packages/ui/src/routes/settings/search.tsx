import {useId, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {PiFilmSlateFill} from 'react-icons/pi'

import {Button} from '@/components/ui/button'
import {useDrawerOrDialog} from '@/components/ui/drawer-or-dialog'
import {InfoTooltip} from '@/components/ui/info-tooltip'
import {PickList, PickListAdd, PickListHeading, PickListRow} from '@/components/ui/pick-list'
import {Switch} from '@/components/ui/switch'
import {toast} from '@/components/ui/toast'
import {MiniBrowser} from '@/features/files/components/mini-browser'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {FolderTrail, useFolderTrail} from '@/features/files/components/shared/folder-trail'
import {useHomePath} from '@/features/files/hooks/use-home-path'
import {cn} from '@/lib/utils'
import {useConfirmation} from '@/providers/confirmation'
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
	const folderTrail = useFolderTrail()
	const [pickerOpen, setPickerOpen] = useState(false)
	const filmsSwitchId = useId()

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

	// Whether films and TV episodes are left out is one setting for the whole device, and the owner's
	const isOwner = trpcReact.user.get.useQuery().data?.role === 'owner'
	const filmsExcludedQ = trpcReact.search.filmsExcluded.useQuery(undefined, {enabled: isOwner})
	const setFilmsExcluded = trpcReact.search.setFilmsExcluded.useMutation({
		onSuccess: (filmsExcluded) => {
			utils.search.filmsExcluded.setData(undefined, filmsExcluded)
			// The ones left out are to be read after all
			void utils.search.indexing.invalidate()
		},
		onError: () => toast.error(t('settings.search.exclude-films.failed'), {area: 'settings'}),
	})
	// Shown as asked for while it is saved. Left out until the owner says otherwise.
	const filmsExcluded = setFilmsExcluded.isPending ? setFilmsExcluded.variables.excluded : (filmsExcludedQ.data ?? true)

	// Whether the models use the GPU is one setting for the whole device too, on a device that has one
	const hasGpu = (trpcReact.hardware.gpu.getInfo.useQuery(undefined, {enabled: isOwner}).data?.gpus.length ?? 0) > 0
	const onGpuQ = trpcReact.search.indexingOnGpu.useQuery(undefined, {enabled: isOwner})
	const setOnGpu = trpcReact.search.setIndexingOnGpu.useMutation({
		onSuccess: (onGpu) => utils.search.indexingOnGpu.setData(undefined, onGpu),
		onError: () => toast.error(t('settings.search.use-gpu.failed'), {area: 'settings'}),
	})
	// Shown as asked for while it is saved. Used until the owner says otherwise.
	const onGpu = setOnGpu.isPending ? setOnGpu.variables.enabled : (onGpuQ.data ?? true)

	// Starting over: everything worked out from the files is thrown away and worked
	// out again. It is every account's files at once, so it is the owner's to do.
	//
	// TEMPORARY: remove before the public launch, with the card for it below, its
	// strings and the search.reanalyze RPC in umbreld. It is here for beta testers
	// to analyze again once the analysis is kept from overheating their device.
	const confirm = useConfirmation()
	const pageTop = useRef<HTMLDivElement>(null)
	const reanalyze = trpcReact.search.reanalyze.useMutation({
		onSuccess: () => {
			// The counts start from nothing again
			void utils.search.status.invalidate()
			void utils.search.indexing.invalidate()
			// Back to the top, where the analysis is seen to begin again
			const calm = window.matchMedia('(prefers-reduced-motion: reduce)').matches
			pageTop.current?.scrollIntoView({block: 'start', behavior: calm ? 'auto' : 'smooth'})
		},
		onError: () => toast.error(t('settings.search.reanalyze.failed'), {area: 'settings'}),
	})
	const askToReanalyze = async () => {
		try {
			const {actionValue} = await confirm({
				title: t('settings.search.reanalyze.confirm-title'),
				message: t('settings.search.reanalyze.confirm-message'),
				actions: [
					{label: t('settings.search.reanalyze.confirm'), value: 'reanalyze', variant: 'destructive'},
					{label: t('cancel'), value: 'cancel', variant: 'default'},
				],
			})
			if (actionValue === 'reanalyze') reanalyze.mutate()
		} catch {
			// Thought better of
		}
	}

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
				{/* The title keeps its place, and sits as close to the paragraph about it as a header's own would */}
				<Header className='-mb-2.5'>
					<Title>{t('settings.search')}</Title>
				</Header>
				<Scroller>
					<div ref={pageTop} className='flex flex-col gap-6'>
						{/* What Smart Search is. It scrolls away with the page: pinned above it,
						    a paragraph leaves a phone little room for anything else. */}
						<Description className='text-13 leading-snug text-white/50 contrast-more:text-white/70'>
							{namesOnly
								? t('settings.search.page-description.names-only')
								: window.matchMedia('(pointer: coarse)').matches
									? t('settings.search.page-description.touch')
									: t('settings.search.page-description', {shortcut: `${cmdOrCtrl()}K`})}
						</Description>

						{/* Analysis: how far along it is, each kind of it, and what it runs on */}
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
							{/* Whether the models use the GPU: one setting for the whole device, and the owner's */}
							{isOwner && hasGpu && !namesOnly && (
								<label className='flex items-start gap-x-4 border-t border-white/6 p-4'>
									<div className='min-w-0 flex-1'>
										<h3 className='text-15 leading-tight font-medium -tracking-2'>
											{t('settings.search.use-gpu.title')}
										</h3>
										<p className='mt-1 text-13 leading-snug text-white/50'>
											{t('settings.search.use-gpu.description')}
										</p>
									</div>
									<Switch
										className={cn(setOnGpu.isPending && 'umbrel-pulse')}
										checked={onGpu}
										onCheckedChange={(enabled) => setOnGpu.mutate({enabled})}
										disabled={!onGpuQ.isSuccess || setOnGpu.isPending}
									/>
								</label>
							)}
						</section>

						{/* Exclusions: what is left out of the analysis */}
						<section className='flex flex-col gap-3'>
							<PickListHeading
								title={t('settings.search.excluded.title')}
								description={t('settings.search.excluded.description')}
							/>
							<PickList
								add={
									<PickListAdd onClick={() => setPickerOpen(true)} disabled={!excludedQ.data || setExcluded.isPending}>
										{t('settings.search.excluded.add')}
									</PickListAdd>
								}
							>
								{/* Films and TV episodes: on the list for good, and switched rather than
								    taken off. One setting for the whole device, and the owner's. */}
								{isOwner && (
									<PickListRow
										key='films'
										icon={
											<span className='flex size-6 items-center justify-center rounded-6 bg-white/10'>
												<PiFilmSlateFill className='size-3.5 text-white/80' />
											</span>
										}
										trailing={
											<Switch
												id={filmsSwitchId}
												className={cn(setFilmsExcluded.isPending && 'umbrel-pulse')}
												checked={filmsExcluded}
												onCheckedChange={(excluded) => setFilmsExcluded.mutate({excluded})}
												disabled={!filmsExcludedQ.isSuccess || setFilmsExcluded.isPending}
											/>
										}
									>
										{/* Both lines flip the switch. The "i" between them does not: it says how
										    a film is told from a video of your own. */}
										<div className='min-w-0 flex-1 py-2'>
											<div className='flex items-center gap-1.5'>
												<label htmlFor={filmsSwitchId} className='truncate text-14 -tracking-2'>
													{t('settings.search.exclude-films.title')}
												</label>
												<InfoTooltip className='translate-y-[0.5px]'>
													{t('settings.search.exclude-films.tooltip')}
												</InfoTooltip>
											</div>
											<label
												htmlFor={filmsSwitchId}
												className='block text-12 leading-snug text-white/40 contrast-more:text-white/70'
											>
												{t('settings.search.exclude-films.description')}
											</label>
										</div>
									</PickListRow>
								)}
								{excluded.map((path) => {
									const segments = folderTrail(path)
									const name = segments.at(-1) ?? path
									return (
										<PickListRow
											key={path}
											icon={
												<FileItemIcon
													item={{path, name, type: 'directory', modified: 0, size: 0, operations: []}}
													className='size-6'
												/>
											}
											onRemove={() => setExcluded.mutate({paths: excluded.filter((other) => other !== path)})}
											removeLabel={t('settings.search.excluded.remove', {name})}
											removeDisabled={setExcluded.isPending}
										>
											<FolderTrail segments={segments} />
										</PickListRow>
									)
								})}
							</PickList>
						</section>

						{/* Starting over, for when what Search finds has gone wrong. Last on the
						    page: it is the one thing here that is seldom wanted. */}
						{/* TEMPORARY: remove before the public launch (see `reanalyze` above) */}
						{isOwner && status && !namesOnly && (
							<section className='flex items-center gap-x-4 rounded-12 bg-white/6 p-4'>
								<div className='min-w-0 flex-1'>
									<h3 className='text-15 leading-tight font-medium -tracking-2'>
										{t('settings.search.reanalyze.title')}
									</h3>
									<p className='mt-1 text-13 leading-snug text-white/50 contrast-more:text-white/70'>
										{t('settings.search.reanalyze.description')}
									</p>
								</div>
								<Button
									size='sm'
									className={cn(reanalyze.isPending && 'umbrel-pulse')}
									onClick={askToReanalyze}
									disabled={reanalyze.isPending}
								>
									{t('settings.search.reanalyze.action')}
								</Button>
							</section>
						)}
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
