import {useEffect, useRef, useState} from 'react'
import {useTranslation} from 'react-i18next'
import {RiCloseCircleFill} from 'react-icons/ri'
import {Link} from 'react-router-dom'

import {ContextMenu, ContextMenuContent, ContextMenuItem, ContextMenuTrigger} from '@/components/ui/context-menu'
import {Popover, PopoverAnchor, PopoverClose, PopoverContent} from '@/components/ui/popover'
import {contextMenuClasses} from '@/components/ui/shared/menu'
import {useQueryParams} from '@/hooks/use-query-params'
import {cn} from '@/lib/utils'
import {prefetchSection} from '@/modules/prefetch'
import {WallpaperPicker} from '@/routes/settings/_components/wallpaper-picker'
import {trpcReact} from '@/trpc/trpc'
import {t} from '@/utils/i18n'

import {ShortcutPopover} from './shortcut-dialog'

export function DesktopContextMenu({children}: {children: React.ReactNode}) {
	const {t} = useTranslation()
	const [show, setShow] = useState(false)
	const [showShortcut, setShowShortcut] = useState(false)
	const contentRef = useRef<HTMLDivElement>(null)
	const anchorRef = useRef<HTMLDivElement>(null)
	const shortcutAnchorRef = useRef<HTMLDivElement>(null)
	const {params, addLinkSearchParams, remove} = useQueryParams()
	const isShowingDialog = params.get('dialog') !== null
	const utils = trpcReact.useUtils()

	// Open the shortcut popover when triggered via URL (e.g., from Cmd+K)
	useEffect(() => {
		if (params.get('dialog') === 'add-shortcut') {
			if (shortcutAnchorRef.current) {
				shortcutAnchorRef.current.style.top = `${window.innerHeight / 2}px`
				shortcutAnchorRef.current.style.left = `${window.innerWidth / 2}px`
			}
			setShowShortcut(true)
			remove('dialog')
		}
	}, [params])

	return (
		<>
			<ContextMenu
				modal={false}
				// The menu opening is the first sign of a trip to the widget editor:
				// warm its code and data so it's whole when it comes up
				onOpenChange={(open) => {
					if (open) void prefetchSection('edit-widgets', utils)
				}}
			>
				<ContextMenuTrigger disabled={isShowingDialog}>{children}</ContextMenuTrigger>
				<ContextMenuContent ref={contentRef}>
					<ContextMenuItem
						onSelect={() => {
							const {top, left} = contentRef.current!.getBoundingClientRect()
							shortcutAnchorRef.current!.style.top = `${top - 28}px`
							shortcutAnchorRef.current!.style.left = `${left - 60}px`
							setTimeout(() => setShowShortcut(true), 200)
						}}
					>
						{t('desktop.context-menu.add-shortcut')}
					</ContextMenuItem>
					<ContextMenuItem asChild>
						<Link to='/edit-widgets'>{t('desktop.context-menu.edit-widgets')}</Link>
					</ContextMenuItem>
					<ContextMenuItem
						onSelect={() => {
							const {top, left} = contentRef.current!.getBoundingClientRect()
							anchorRef.current!.style.top = `${top}px`
							anchorRef.current!.style.left = `${left}px`
							setTimeout(() => setShow(true), 200)
						}}
					>
						{t('desktop.context-menu.change-wallpaper')}
					</ContextMenuItem>
					<ContextMenuItem asChild className={contextMenuClasses.item.rootDestructive}>
						<Link to={{search: addLinkSearchParams({dialog: 'logout'})}}>{t('desktop.context-menu.logout')}</Link>
					</ContextMenuItem>
				</ContextMenuContent>
			</ContextMenu>

			<Popover open={show} onOpenChange={(open) => setShow(open)}>
				<PopoverAnchor className='fixed' ref={anchorRef} />
				{/* `relative` fixes Safari paint bug caused by the `mask-image` property in the `WallpaperPicker` not playing well with the popover `transform: translate()`. On hovering the close button, Safari would jump the wallpaper picker in the wrong spot. */}
				<PopoverContent align='start' className='relative py-2.5 pr-5 pl-1.5'>
					<CloseButton className='absolute top-2 right-2' />
					<WallpaperPicker maxW={300} />
				</PopoverContent>
			</Popover>

			<ShortcutPopover open={showShortcut} onOpenChange={setShowShortcut} anchorRef={shortcutAnchorRef} />
		</>
	)
}

const CloseButton = ({className}: {className: string}) => (
	<PopoverClose
		className={cn(
			'rounded-full opacity-30 ring-white/60 outline-hidden transition-opacity hover:opacity-40 focus-visible:opacity-40 focus-visible:ring-2 contrast-more:opacity-80 contrast-more:hover:opacity-100 contrast-more:focus-visible:opacity-100',
			className,
		)}
	>
		<RiCloseCircleFill className='h-4 w-4' />
		<span className='sr-only'>{t('close')}</span>
	</PopoverClose>
)
