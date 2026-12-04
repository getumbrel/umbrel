import {useCallback, useState} from 'react'
import {flushSync} from 'react-dom'

import {cn} from '@/lib/utils'

export function FadeInImg({src, alt, className, onLoad, ref, ...props}: React.ComponentPropsWithRef<'img'>) {
	const [loaded, setLoaded] = useState(false)
	// An image the browser already has (an earlier page showed it) is complete
	// as soon as it is attached: show it as it is rather than fading it in from
	// nothing, which flashed the page's plain colour for half a second. Checked
	// at the start of the next frame, once the browser has picked its source (a
	// <picture>'s is chosen after it is attached), and applied before that frame
	// is styled and painted, so no transition runs
	const attach = useCallback(
		(element: HTMLImageElement | null) => {
			if (element) {
				requestAnimationFrame(() => {
					if (element.isConnected && element.complete && element.naturalWidth > 0) flushSync(() => setLoaded(true))
				})
			}
			if (typeof ref === 'function') ref(element)
			else if (ref) ref.current = element
		},
		[ref],
	)

	return (
		<img
			ref={attach}
			src={src}
			alt={alt}
			className={cn('transition-opacity duration-500 fill-mode-both', loaded ? 'opacity-100' : 'opacity-0', className)}
			onLoad={(e) => {
				setLoaded(true)
				onLoad?.(e)
			}}
			{...props}
		/>
	)
}
