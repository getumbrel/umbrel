import {useNavigate} from 'react-router-dom'

import {AppDropdown} from '@/modules/immersive-picker'
import {usePickerTarget} from '@/modules/immersive-picker/target'

import {TerminalDialogContent, TerminalTitleBackLink} from './_shared'
import {XTermTerminal} from './terminal'

export function App({appId}: {appId: string}) {
	const navigate = useNavigate()
	const {linkToTarget} = usePickerTarget('terminal')
	const setAppId = (id: string) => navigate(linkToTarget({type: 'app', appId: id}))

	return (
		<TerminalDialogContent>
			<div className='flex w-full flex-wrap items-center justify-between gap-2 pe-6'>
				<TerminalTitleBackLink />
				<AppDropdown appId={appId} setAppId={setAppId} />
			</div>
			<XTermTerminal appId={appId} />
		</TerminalDialogContent>
	)
}
