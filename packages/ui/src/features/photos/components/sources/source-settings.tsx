import {Check, ChevronDown} from 'lucide-react'
import {useState} from 'react'
import {useTranslation} from 'react-i18next'

import {DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger} from '@/components/ui/dropdown-menu'
import {PickList, PickListAdd, PickListHeading, PickListRow} from '@/components/ui/pick-list'
import {MiniBrowser} from '@/features/files/components/mini-browser'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {FolderTrail, useFolderTrail} from '@/features/files/components/shared/folder-trail'
import {type ImportScopeMode, type SourceSettings} from '@/features/photos/hooks/use-photo-sources'

// Settings for pull sources that can go stale (auto-import switch, per-drive
// scope) return with the post-v1 source types (drives, shares)

// The folders a scope choice is about: what they are for, a row for each with the
// way down to it from the source's root, and the row that adds another through the
// picker over the source's own tree. Shared by the settings here and the This-Umbrel
// step of the add dialog.
export function ScopeFolderList({
	rootPath,
	scope,
	onChange,
}: {
	rootPath: string
	scope: SourceSettings['scope']
	onChange: (scope: SourceSettings['scope']) => void
}) {
	const {t} = useTranslation()
	const folderTrail = useFolderTrail()
	const [pickerOpen, setPickerOpen] = useState(false)
	const isOnly = scope.mode === 'only'
	const removePath = (path: string) => onChange({...scope, paths: scope.paths.filter((p) => p !== path)})
	const addPath = (path: string) => {
		if (scope.paths.includes(path)) return
		onChange({...scope, paths: [...scope.paths, path]})
	}

	return (
		<section className='flex flex-col gap-3'>
			<PickListHeading
				title={isOnly ? t('photos-source.scope-only-folders') : t('photos-source.scope-except-folders')}
				// Either choice needs a folder to be about: said while none is chosen
				description={
					scope.paths.length > 0
						? undefined
						: isOnly
							? t('photos-source.scope-only-empty')
							: t('photos-source.scope-except-empty')
				}
			/>
			{/* Bordered, as the cards around it in the Photos dialogs are */}
			<PickList
				className='border border-white/10 bg-white/5'
				add={<PickListAdd onClick={() => setPickerOpen(true)}>{t('photos-source.scope-add-folder')}</PickListAdd>}
			>
				{scope.paths.map((path) => {
					const segments = path.startsWith(`${rootPath}/`)
						? path
								.slice(rootPath.length + 1)
								.split('/')
								.filter(Boolean)
						: folderTrail(path)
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
							onRemove={() => removePath(path)}
							removeLabel={t('photos-source.scope-remove-folder', {name})}
						>
							<FolderTrail segments={segments} />
						</PickListRow>
					)
				})}
			</PickList>
			{/* Folder picker over the source's own tree */}
			<MiniBrowser
				open={pickerOpen}
				onOpenChange={setPickerOpen}
				rootPath={rootPath}
				preselectOnOpen={false}
				selectionMode='folders'
				disabledPaths={[rootPath, ...scope.paths]}
				title={isOnly ? t('photos-source.picker-title-only') : t('photos-source.picker-title-except')}
				onSelect={(path) => {
					addPath(path)
					setPickerOpen(false)
				}}
			/>
		</section>
	)
}

// The This-Umbrel scope as one big picker: the Files mark and the current
// choice on the trigger, all three choices with a check in the menu, and the
// folder list beneath when the choice needs one. Shared by the add dialog's
// This-Umbrel step and the source details dialog.
export function UmbrelScopeSettings({
	rootPath,
	scope,
	onChange,
}: {
	rootPath: string
	scope: SourceSettings['scope']
	onChange: (scope: SourceSettings['scope']) => void
}) {
	const {t} = useTranslation()
	const options: {mode: ImportScopeMode; title: string; description: string}[] = [
		{
			mode: 'everything',
			title: t('photos-add-source.umbrel-scope-all'),
			description: t('photos-add-source.umbrel-scope-all-description'),
		},
		{
			mode: 'everything-except',
			title: t('photos-add-source.umbrel-scope-except'),
			description: t('photos-add-source.umbrel-scope-except-description'),
		},
		{
			mode: 'only',
			title: t('photos-add-source.umbrel-scope-only'),
			description: t('photos-add-source.umbrel-scope-only-description'),
		},
	]
	const current = options.find((option) => option.mode === scope.mode) ?? options[0]!

	return (
		<>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<button
						type='button'
						className='flex w-full items-center gap-3.5 rounded-xl border border-white/10 bg-white/5 p-3 text-left outline-hidden transition-colors hover:bg-white/10'
					>
						<img src='/assets/dock/dock-files.webp' alt='' className='size-10 shrink-0' draggable={false} />
						<span className='min-w-0 flex-1'>
							<span className='block text-sm'>{current.title}</span>
							<span className='mt-0.5 block text-12 leading-relaxed text-white/50'>{current.description}</span>
						</span>
						<ChevronDown className='size-4 shrink-0 text-white/40' />
					</button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align='start' className='w-(--radix-dropdown-menu-trigger-width)'>
					{options.map((option) => (
						<DropdownMenuItem
							key={option.mode}
							onSelect={() => onChange({mode: option.mode, paths: option.mode === 'everything' ? [] : scope.paths})}
						>
							<span className='min-w-0 flex-1'>
								<span className='block text-14 font-medium'>{option.title}</span>
								<span className='block text-12 text-white/40'>{option.description}</span>
							</span>
							{scope.mode === option.mode && <Check className='ml-3 size-4 shrink-0 text-brand-lighter' />}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
			{scope.mode !== 'everything' && <ScopeFolderList rootPath={rootPath} scope={scope} onChange={onChange} />}
		</>
	)
}

// Phones keep their settings in the Umbrel app; there is nothing to configure here
export function PushSourceSettings() {
	const {t} = useTranslation()
	return (
		<p className='rounded-xl border border-white/10 bg-white/5 px-3.5 py-3 text-12 leading-relaxed text-white/60'>
			{t('photos-source.phone-settings-note')}
		</p>
	)
}
