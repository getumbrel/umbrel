import {lazy, Suspense, useState} from 'react'
import {useTranslation} from 'react-i18next'

import {AppIcon} from '@/components/app-icon'
import {listClass} from '@/components/ui/list'
import {PickList, PickListAdd, PickListHeading, PickListName, PickListRow} from '@/components/ui/pick-list'
import {SearchablePicker} from '@/components/ui/searchable-picker'
import {FileItemIcon} from '@/features/files/components/shared/file-item-icon'
import {FolderTrail, useFolderTrail} from '@/features/files/components/shared/folder-trail'
import {MachineAppIcon} from '@/features/machines/components/machine-app-icon'
import type {Machine} from '@/features/machines/types'
import {cn} from '@/lib/utils'
import {ShareAllToggle, ShareEveryoneRow} from '@/modules/user-sharing'
import {isStorageCategoryPath} from '@/modules/user-sharing/new-user-access'
import {BackButton, Divider, SectionLabel} from '@/routes/settings/_components/shared'
import {RouterOutput} from '@/trpc/trpc'

const MiniBrowser = lazy(() =>
	import('@/features/files/components/mini-browser').then((module) => ({default: module.MiniBrowser})),
)

export type McpPermissions = RouterOutput['mcp']['getSettings']['permissions']
export type InstalledApp = {id: string; name: string; icon?: string}

// ─── App access drill-in ────────────────────────────────────────────
// Deliberately mirrors the member-sharing surfaces in users.tsx — the product
// metaphor is "like sharing with a member, but it's your agent".

export function AppAccessDetail({
	permissions,
	installedApps,
	busy,
	onUpdate,
	onBack,
}: {
	permissions: McpPermissions
	installedApps: InstalledApp[]
	busy: boolean
	onUpdate: (patch: Partial<McpPermissions>) => void
	onBack: () => void
}) {
	const {t} = useTranslation()

	const allApps = permissions.apps === 'all'
	const grantedAppIds = permissions.apps === 'all' ? [] : permissions.apps
	const appById = new Map(installedApps.map((app) => [app.id, app]))
	const availableApps = installedApps.filter((app) => !grantedAppIds.includes(app.id))

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('mcp')}</BackButton>

			<section className='flex flex-col gap-3'>
				<PickListHeading
					// Flush with the page's other headings and its cards
					className='px-0'
					title={t('mcp-apps')}
					description={t('mcp-app-access-description')}
					action={
						<ShareAllToggle
							label={t('mcp-all-apps')}
							tooltip={t('mcp-all-apps-description')}
							checked={allApps}
							disabled={busy}
							className={cn(busy && 'umbrel-pulse')}
							onCheckedChange={(checked) => onUpdate({apps: checked ? 'all' : []})}
						/>
					}
				/>
				<PickList
					capped
					note={allApps ? t('mcp-all-apps-active') : undefined}
					add={
						!allApps && (
							<SearchablePicker
								align='start'
								placeholder={t('app-picker.search')}
								items={availableApps.map((app) => ({
									value: app.id,
									label: app.name || app.id,
									icon: <AppIcon size={24} src={app.icon} className='shrink-0 rounded-6' />,
								}))}
								onSelect={(id) => onUpdate({apps: [...grantedAppIds, id]})}
							>
								<PickListAdd disabled={availableApps.length === 0 || busy}>{t('mcp-pick-app')}</PickListAdd>
							</SearchablePicker>
						)
					}
				>
					{grantedAppIds.map((appId) => {
						const name = appById.get(appId)?.name ?? appId
						return (
							<PickListRow
								key={appId}
								icon={<AppIcon size={24} src={appById.get(appId)?.icon} className='rounded-6' />}
								onRemove={() => onUpdate({apps: grantedAppIds.filter((id) => id !== appId)})}
								removeLabel={t('mcp-remove-app', {name})}
								removeDisabled={busy}
							>
								<PickListName>{name}</PickListName>
							</PickListRow>
						)
					})}
				</PickList>
			</section>
		</div>
	)
}

// ─── Machine access drill-in ────────────────────────────────────────
// The same shape as app access: a machine grant hands the agent the whole
// machine, screen and input included.

export function MachineAccessDetail({
	permissions,
	machines,
	busy,
	onUpdate,
	onBack,
}: {
	permissions: McpPermissions
	machines: Machine[]
	busy: boolean
	onUpdate: (patch: Partial<McpPermissions>) => void
	onBack: () => void
}) {
	const {t} = useTranslation()

	const allMachines = permissions.machines === 'all'
	const grantedMachineIds = permissions.machines === 'all' ? [] : permissions.machines
	const machineById = new Map(machines.map((machine) => [machine.id, machine]))
	const availableMachines = machines.filter((machine) => !grantedMachineIds.includes(machine.id))

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('mcp')}</BackButton>

			<section className='flex flex-col gap-3'>
				<PickListHeading
					// Flush with the page's other headings and its cards
					className='px-0'
					title={t('mcp-machines')}
					description={t('mcp-machine-access-description')}
					action={
						<ShareAllToggle
							label={t('mcp-all-machines')}
							tooltip={t('mcp-all-machines-description')}
							checked={allMachines}
							disabled={busy}
							className={cn(busy && 'umbrel-pulse')}
							onCheckedChange={(checked) => onUpdate({machines: checked ? 'all' : []})}
						/>
					}
				/>
				<PickList
					capped
					note={allMachines ? t('mcp-all-machines-active') : undefined}
					add={
						!allMachines && (
							<SearchablePicker
								align='start'
								placeholder={t('app-picker.search')}
								items={availableMachines.map((machine) => ({
									value: machine.id,
									label: machine.name,
									icon: <MachineAppIcon osId={machine.osId} state={machine.state} className='size-6' />,
								}))}
								onSelect={(id) => onUpdate({machines: [...grantedMachineIds, id]})}
							>
								<PickListAdd disabled={availableMachines.length === 0 || busy}>{t('mcp-pick-machine')}</PickListAdd>
							</SearchablePicker>
						)
					}
				>
					{grantedMachineIds.map((machineId) => {
						const machine = machineById.get(machineId)
						const name = machine?.name ?? machineId
						return (
							<PickListRow
								key={machineId}
								icon={<MachineAppIcon osId={machine?.osId ?? 'custom'} state={machine?.state} className='size-6' />}
								onRemove={() => onUpdate({machines: grantedMachineIds.filter((id) => id !== machineId)})}
								removeLabel={t('mcp-remove-machine', {name})}
								removeDisabled={busy}
							>
								<PickListName>{name}</PickListName>
							</PickListRow>
						)
					})}
				</PickList>
			</section>
		</div>
	)
}

// ─── File access drill-in ───────────────────────────────────────────

export function FileAccessDetail({
	permissions,
	busy,
	onUpdate,
	onBack,
}: {
	permissions: McpPermissions
	busy: boolean
	onUpdate: (patch: Partial<McpPermissions>) => void
	onBack: () => void
}) {
	const {t} = useTranslation()
	const folderTrail = useFolderTrail()

	const [isFolderPickerOpen, setIsFolderPickerOpen] = useState(false)

	const allFolders = permissions.files === 'all'
	const grantedFolders = permissions.files === 'all' ? [] : permissions.files

	// External and Network are whole-category grants surfaced as storage
	// toggles (like the users dialog), not ordinary folder rows
	const folderGrants = grantedFolders.filter((path) => !isStorageCategoryPath(path))
	const toggleStorageGrant = (path: '/External' | '/Network', granted: boolean) =>
		onUpdate({files: granted ? [...grantedFolders, path] : grantedFolders.filter((item) => item !== path)})

	return (
		<div className='flex flex-col gap-y-5'>
			<BackButton onClick={onBack}>{t('mcp')}</BackButton>

			<section className='flex flex-col gap-3'>
				<PickListHeading
					// Flush with the page's other headings and its cards
					className='px-0'
					title={t('mcp-folders')}
					description={t('mcp-file-access-description')}
					action={
						<ShareAllToggle
							label={t('mcp-all-folders')}
							tooltip={t('mcp-all-folders-description')}
							checked={allFolders}
							disabled={busy}
							className={cn(busy && 'umbrel-pulse')}
							onCheckedChange={(checked) => onUpdate({files: checked ? 'all' : []})}
						/>
					}
				/>
				<PickList
					capped
					note={allFolders ? t('mcp-all-folders-active') : undefined}
					add={
						!allFolders && (
							<PickListAdd disabled={busy} onClick={() => setIsFolderPickerOpen(true)}>
								{t('mcp-pick-folder')}
							</PickListAdd>
						)
					}
				>
					{folderGrants.map((path) => {
						const segments = folderTrail(path)
						const name = segments.at(-1) ?? path
						return (
							<PickListRow
								key={path}
								icon={
									<FileItemIcon
										item={{name, path, type: 'directory', modified: 0, size: 0, operations: []}}
										className='size-6'
									/>
								}
								onRemove={() => onUpdate({files: grantedFolders.filter((item) => item !== path)})}
								removeLabel={t('mcp-remove-folder', {name})}
								removeDisabled={busy}
							>
								<FolderTrail segments={segments} />
							</PickListRow>
						)
					})}
				</PickList>
			</section>

			<Divider />

			<section className='flex flex-col gap-2'>
				<SectionLabel>{t('mcp-storage-access')}</SectionLabel>
				<div className={listClass}>
					<ShareEveryoneRow
						className='p-3'
						title={t('mcp-usb-storage')}
						description={t('mcp-usb-storage-description')}
						checked={allFolders || grantedFolders.includes('/External')}
						disabled={busy || allFolders}
						onCheckedChange={(checked) => toggleStorageGrant('/External', checked)}
					/>
					<ShareEveryoneRow
						className='p-3'
						title={t('mcp-network-storage')}
						description={t('mcp-network-storage-description')}
						checked={allFolders || grantedFolders.includes('/Network')}
						disabled={busy || allFolders}
						onCheckedChange={(checked) => toggleStorageGrant('/Network', checked)}
					/>
				</div>
			</section>

			<Suspense>
				{isFolderPickerOpen && (
					<MiniBrowser
						open={isFolderPickerOpen}
						onOpenChange={setIsFolderPickerOpen}
						rootPath='/Home'
						selectionMode='folders'
						preselectOnOpen={false}
						disabledPaths={folderGrants}
						title={t('mcp-add-folder')}
						onSelect={(path) => {
							setIsFolderPickerOpen(false)
							onUpdate({files: [...grantedFolders, path]})
						}}
					/>
				)}
			</Suspense>
		</div>
	)
}
