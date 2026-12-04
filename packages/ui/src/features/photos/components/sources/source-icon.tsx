import {useTranslation} from 'react-i18next'

import androidIcon from '@/features/files/assets/android-phone-icon-128.webp'
import externalStorageIcon from '@/features/files/assets/external-storage-icon.png'
import iphoneIcon from '@/features/files/assets/iphone-icon-128.webp'
import nasIcon from '@/features/files/assets/nas-icon-active.png'
import {useAccounts} from '@/features/photos/hooks/use-accounts'
import type {SourceType} from '@/features/photos/hooks/use-photo-sources'
import {cn} from '@/lib/utils'
import {AccountAvatar} from '@/modules/auth/account-avatar'

// The add dialog's coming-soon cards still draw the post-v1 device kinds, so
// the icon keeps their artwork beyond the API's own SourceType
type IconType = SourceType | 'external-drive' | 'network-share'

// Same device artwork the Files sidebar uses for drives, NAS and phones; the
// umbrelOS mark for this device; for an account that shares its photos, the
// account's own avatar (`accountId` says whose). This device's is its own
// account's avatar too where it is given one: beside other accounts' (see
// usePhotoSources). `size` is the box in px.
export function SourceIcon({
	type,
	accountId,
	size = 20,
	className,
}: {
	type: IconType
	accountId?: string
	size?: number
	className?: string
}) {
	const {t} = useTranslation()
	const {account} = useAccounts()
	const box = {width: size, height: size}
	if (type === 'account' || (type === 'umbrel' && accountId)) {
		const {name, avatarUrl} = account(accountId ?? '')
		return (
			<AccountAvatar
				name={name}
				userId={accountId ?? ''}
				avatarUrl={avatarUrl}
				size={size}
				className={cn('!shadow-none', className)}
			/>
		)
	}
	switch (type) {
		case 'umbrel':
			return (
				<img
					src='/assets/umbrel-ios.png'
					alt='umbrelOS'
					style={{...box, borderRadius: Math.round(size * 0.23)}}
					className={cn('shrink-0', className)}
					draggable={false}
				/>
			)
		case 'external-drive':
			return (
				<img
					src={externalStorageIcon}
					alt={t('external-drive')}
					style={box}
					className={cn('shrink-0', className)}
					draggable={false}
				/>
			)
		case 'network-share':
			return <img src={nasIcon} alt='NAS' style={box} className={cn('shrink-0', className)} draggable={false} />
		case 'iphone':
			return <img src={iphoneIcon} alt='iPhone' style={box} className={cn('shrink-0', className)} draggable={false} />
		case 'android':
			return <img src={androidIcon} alt='Android' style={box} className={cn('shrink-0', className)} draggable={false} />
	}
}
