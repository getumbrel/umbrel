import * as DialogPrimitive from '@radix-ui/react-dialog'
import {useTranslation} from 'react-i18next'
import {RiCloseCircleFill} from 'react-icons/ri'

import {cn} from '@/lib/utils'
import {dialogHeaderCircleButtonClass} from '@/utils/element-classes'
import {tw} from '@/utils/tw'

// Roughly concentric with --window-radius, which is 40px from lg and 24px below it.
// The modal inset would push the circle through a 40px curve.
const windowClosePlacementClass = tw`pointer-events-auto absolute top-3 right-3 z-[60] lg:top-5 lg:right-5`

const closeSurfaceClass = {
	modal: tw`pointer-events-auto absolute top-2 right-2 z-[60]`,
	immersive: windowClosePlacementClass,
	sheet: windowClosePlacementClass,
}

// The cross is cut out of its circle, so it is whatever is under it: the same button sits
// right on a near-black window, a tinted one, a sheet of glass and footage alike
export function CloseButton({className, ...props}: React.ComponentProps<'button'>) {
	const {t} = useTranslation()
	return (
		<button type='button' className={cn(dialogHeaderCircleButtonClass, className)} {...props}>
			<RiCloseCircleFill className='h-5 w-5 lg:h-6 lg:w-6' />
			<span className='sr-only'>{t('close')}</span>
		</button>
	)
}

// The one close button in umbrelOS. Windows draw it themselves (see DialogContent and
// ImmersiveDialogContent), so a caller only ever renders it for a hand-built surface.
export function DialogCloseButton({surface = 'modal'}: {surface?: keyof typeof closeSurfaceClass}) {
	return (
		<DialogPrimitive.Close asChild>
			<CloseButton data-close-surface={surface} className={closeSurfaceClass[surface]} />
		</DialogPrimitive.Close>
	)
}
