import {useTranslation} from 'react-i18next'

import {BackLink, ImmersivePickerDialogContent} from '@/modules/immersive-picker'
import {usePickerTarget} from '@/modules/immersive-picker/target'

export function TerminalTitleBackLink() {
	const {t} = useTranslation()
	const {linkToTarget} = usePickerTarget('terminal')
	return <BackLink to={linkToTarget({type: 'picker'})}>{t('terminal')}</BackLink>
}

// Escape belongs to the shell while a session has the keyboard: editors and pagers live on it. With
// focus anywhere else in the window, or once the session is over, it closes the window as usual.
function keepEscapeForShell(event: KeyboardEvent) {
	if (!(event.target instanceof Element)) return
	if (event.target.closest('.umbrel-terminal[data-session="live"]')) event.preventDefault()
}

export function TerminalDialogContent({children}: {children: React.ReactNode}) {
	return <ImmersivePickerDialogContent onEscapeKeyDown={keepEscapeForShell}>{children}</ImmersivePickerDialogContent>
}
