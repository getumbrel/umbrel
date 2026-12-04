import {useTranslation} from 'react-i18next'

import {useHomeDirectoryName} from '@/features/files/hooks/use-home-directory-name'
import {useAccounts, useMe} from '@/features/photos/hooks/use-accounts'
import {RouterOutput, trpcReact} from '@/trpc/trpc'
import {firstNameFromFullName} from '@/utils/misc'

export type PhotoSource = RouterOutput['photos']['sources']['list'][number]
export type SourceType = PhotoSource['type']
export type SourceSettings = {scope: NonNullable<PhotoSource['scope']>}
export type ImportScopeMode = SourceSettings['scope']['mode']

// This Umbrel is scanned by umbrelOS; phones push through the Umbrel app and
// keep their settings on the device.
export function sourceKind(type: SourceType): 'push' | 'pull' {
	return type === 'iphone' || type === 'android' ? 'push' : 'pull'
}

export function usePhotoSources() {
	// Present the built-in Umbrel source with the same account name Files uses,
	// and an account that shares something the same way: "Ben's Umbrel". Among
	// those, this account's own is told apart as they are, by its face
	// (`accountId`, see SourceIcon); with nobody sharing it keeps the Umbrel mark.
	const {t} = useTranslation()
	const homeDirectoryName = useHomeDirectoryName()
	const {account} = useAccounts()
	const me = useMe()
	const query = trpcReact.photos.sources.list.useQuery()
	const shared = (query.data ?? []).some((source) => source.type === 'account')
	return {
		sources: (query.data ?? []).map((source) =>
			source.type === 'umbrel'
				? {...source, name: homeDirectoryName, accountId: shared ? me : undefined}
				: source.type === 'account' && source.accountId
					? {
							...source,
							name: t('files-sidebar.owners-umbrel', {name: firstNameFromFullName(account(source.accountId).name)}),
						}
					: source,
		),
		isLoading: query.isLoading,
		error: query.error,
	}
}

export function usePhotoSource(id: string | undefined) {
	const {sources, isLoading} = usePhotoSources()
	return {source: id ? sources.find((source) => source.id === id) : undefined, isLoading}
}

// Whether a phone is backing up into this library. Undefined until the sources
// have loaded, so callers can tell "no phone yet" from "not yet known".
export function usePhoneSourceConnected() {
	const {sources, isLoading} = usePhotoSources()
	if (isLoading) return undefined
	return sources.some((source) => sourceKind(source.type) === 'push')
}

export function usePhotoSourceActions() {
	const utils = trpcReact.useUtils()
	const update = trpcReact.photos.sources.update.useMutation({onSuccess: () => utils.photos.sources.invalidate()})
	const rename = trpcReact.photos.sources.rename.useMutation({onSuccess: () => utils.photos.sources.invalidate()})
	const remove = trpcReact.photos.sources.remove.useMutation({onSuccess: () => utils.photos.invalidate()})

	return {
		updateSettings: ({id, settings}: {id: string; settings: Partial<SourceSettings>}) =>
			update.mutateAsync({id, ...settings}),
		renameSource: rename.mutateAsync,
		isRenaming: rename.isPending,
		removeSource: remove.mutateAsync,
		isRemoving: remove.isPending,
	}
}
