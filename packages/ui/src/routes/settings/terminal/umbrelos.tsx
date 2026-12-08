import {TerminalDialogContent, TerminalTitleBackLink} from './_shared'
import {XTermTerminal} from './terminal'

export default function UmbrelOs() {
	return (
		<TerminalDialogContent>
			<div className='flex w-full flex-wrap items-center justify-between'>
				<TerminalTitleBackLink />
			</div>
			<XTermTerminal />
		</TerminalDialogContent>
	)
}
