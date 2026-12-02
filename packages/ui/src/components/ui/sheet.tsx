import * as SheetPrimitive from '@radix-ui/react-dialog'
import {cva, type VariantProps} from 'class-variance-authority'
import * as React from 'react'

import {DialogCloseButton} from '@/components/ui/dialog-close-button'
import {cn} from '@/lib/utils'
import {useWallpaper, WallpaperAvifSource} from '@/providers/wallpaper'
import {IS_IPHONE_BROWSER} from '@/utils/misc'

import {sampleWindowSurfaceEdgeColor} from './window-surface-color'

const Sheet = SheetPrimitive.Root

const materialUnderlay: React.CSSProperties = {
	background: 'var(--boot-wallpaper, none) center / cover no-repeat hsl(var(--wallpaper-theme-color, 0 0% 0%))',
}

const SheetTrigger = SheetPrimitive.Trigger

const SheetPortal = (props: SheetPrimitive.DialogPortalProps) => <SheetPrimitive.Portal {...props} />
SheetPortal.displayName = SheetPrimitive.Portal.displayName

// The bottom-zoom side is moved by the window manager's presentation driver
// (modules/window-manager/presentation.ts), not by CSS: it stays mounted, and
// the driver writes its transform and opacity on the compositor, interruptible
// from wherever it is
const slideSheetAnimation =
	'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:duration-100 data-[state=open]:duration-100 data-[state=closed]:fade-out data-[state=closed]:ease-in fill-mode-both'

const sheetVariants = cva('fixed z-30 gap-4 contrast-more:bg-black overflow-hidden outline-hidden', {
	variants: {
		side: {
			top: `inset-x-0 top-0 border-b data-[state=closed]:slide-out-to-top data-[state=open]:slide-in-from-top ${slideSheetAnimation}`,
			bottom: `inset-x-0 bottom-0 data-[state=closed]:slide-out-to-bottom-1/2 data-[state=open]:slide-in-from-bottom-1/2 ${slideSheetAnimation}`,
			'bottom-zoom': 'left-(--safe-left) right-(--safe-right) bottom-0 umbrel-sheet-zoom',
			left: `inset-y-0 left-0 h-full w-3/4 border-r data-[state=closed]:slide-out-to-left data-[state=open]:slide-in-from-left sm:max-w-sm ${slideSheetAnimation}`,
			right: `inset-y-0 right-0 h-full w-3/4 border-l data-[state=closed]:slide-out-to-right data-[state=open]:slide-in-from-right sm:max-w-sm ${slideSheetAnimation}`,
		},
	},
	defaultVariants: {
		side: 'bottom',
	},
})

/**
 * A sheet stops at Safari's bar on an iPhone, and Safari fills the band below
 * with the colour of the fixed layer it finds along the window's bottom edge.
 * The sheet gives it one to find: a floor in the colour the sheet shows down
 * there, which the sheet settles into and the band carries on. This is that
 * colour.
 *
 * It comes from the sheet's own wallpaper image, so that's what this watches:
 * the image loads anew when the wallpaper changes, and its box changes with the
 * window's and collapses when the sheet drops its wallpaper.
 */
function useFloorColor(wallpaperImage: HTMLImageElement | null) {
	const [color, setColor] = React.useState<string>()
	React.useEffect(() => {
		if (!wallpaperImage || !IS_IPHONE_BROWSER) return
		const update = () => setColor((color) => sampleWindowSurfaceEdgeColor(wallpaperImage) ?? color)
		update()
		wallpaperImage.addEventListener('load', update)
		const observer = new ResizeObserver(update)
		observer.observe(wallpaperImage)
		return () => {
			observer.disconnect()
			wallpaperImage.removeEventListener('load', update)
			setColor(undefined)
		}
	}, [wallpaperImage])
	return color
}

interface SheetContentProps
	extends React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content>, VariantProps<typeof sheetVariants> {
	backdrop?: React.ReactNode
	closeButton?: React.ReactNode
	ref?: React.Ref<React.ComponentRef<typeof SheetPrimitive.Content>>
	/**
	 * A plain element instead of Radix's dialog content, for a surface that stays
	 * mounted while closed (the window manager's): a closed Radix content is still
	 * a dismissable layer, and would swallow every Escape pressed on Home. The
	 * caller then owns the open state (`data-window`), focus and dismissal.
	 */
	plain?: boolean
}

function SheetContent({
	side = 'bottom',
	className,
	children,
	backdrop,
	closeButton = <DialogCloseButton surface='sheet' />,
	ref,
	plain = false,
	...props
}: SheetContentProps) {
	const {wallpaper} = useWallpaper()
	const [wallpaperImage, setWallpaperImage] = React.useState<HTMLImageElement | null>(null)
	const floorColor = useFloorColor(wallpaperImage)

	return (
		// <SheetPortal container={document.getElementById("container")}>
		<>
			{backdrop}
			{/* <SheetOverlay /> */}
			<SurfaceElement
				ref={ref}
				plain={plain}
				className={cn(
					sheetVariants({side}),
					// The driver promotes the layer only while it moves; at rest a window is
					// either fully up or hidden outright, and needs no layer of its own
					'umbrel-window-shadow umbrel-window-surface-top',
					className,
				)}
				{...props}
			>
				{/* Keep before other elements to prevent auto-focus on other elements. Some element must be focused for accessibility */}
				{closeButton}
				{/* Clips the wallpaper (a composited, scaled layer) to the rounded corners
				    itself: Safari does not reliably clip a composited child by an ancestor's
				    radius while that ancestor animates, and the transform keeps this layer
				    composited so the clip applies to the child */}
				{/* Under the material until it has decoded: the wallpaper painted at load
				    (public/assets/boot-wallpaper.js) and its colour, not black. A window
				    open straight away on a load (a deep link) showed black there */}
				<div
					className='umbrel-window-surface-top absolute inset-0 transform-gpu overflow-hidden contrast-more:hidden'
					style={materialUnderlay}
				>
					{/* The window's material: mounted once with the window and decoded
					    ahead, so it is there, whole, from the first frame of an open */}
					{/* An empty src resolves to the current document, so fall back to the
					    plain black underneath until a wallpaper is actually resolved */}
					{wallpaper.url && (
						<picture>
							<WallpaperAvifSource wallpaper={wallpaper} tier='thumbnails' />
							<img
								ref={setWallpaperImage}
								src={wallpaper.url}
								alt=''
								aria-hidden='true'
								decoding='async'
								className='umbrel-window-wallpaper absolute inset-0 size-full object-cover object-center'
							/>
						</picture>
					)}
					<div className='umbrel-window-tint absolute inset-0' />
				</div>
				{children}
				{/* Window edge and inner shine */}
				<div className='umbrel-window-chrome umbrel-window-surface-top pointer-events-none absolute inset-0 z-50' />
			</SurfaceElement>
			{/* The floor, on a phone, where the sheet spans the window. It follows the
			    sheet rather than sitting in it: Safari only reads layers fixed to the
			    window, and inside the sheet's transform it would be fixed to the sheet.
			    Safari also passes over a layer 10px tall or less, so under its fade the
			    floor is 12px of solid colour. */}
			{floorColor && (
				<div
					aria-hidden='true'
					className='umbrel-window-floor pointer-events-none fixed inset-x-0 bottom-0 z-30 h-7 md:hidden'
					style={{backgroundColor: floorColor}}
				/>
			)}
		</>
		// </SheetPortal>
	)
}

/** The sheet's own element: Radix's dialog content, or a plain dialog-role div (see `plain`) */
function SurfaceElement({
	plain,
	ref,
	// Radix's own props: a plain element has no use for them, and React would warn about them on a div
	forceMount,
	onEscapeKeyDown,
	onOpenAutoFocus,
	onCloseAutoFocus,
	onInteractOutside,
	onPointerDownOutside,
	onFocusOutside,
	asChild,
	...props
}: React.ComponentPropsWithoutRef<typeof SheetPrimitive.Content> & {
	plain: boolean
	ref?: React.Ref<React.ComponentRef<typeof SheetPrimitive.Content>>
}) {
	if (plain) return <div ref={ref} role='dialog' aria-modal='false' {...props} />
	return (
		<SheetPrimitive.Content
			ref={ref}
			forceMount={forceMount}
			onEscapeKeyDown={onEscapeKeyDown}
			onOpenAutoFocus={onOpenAutoFocus}
			onCloseAutoFocus={onCloseAutoFocus}
			onInteractOutside={onInteractOutside}
			onPointerDownOutside={onPointerDownOutside}
			onFocusOutside={onFocusOutside}
			asChild={asChild}
			{...props}
		/>
	)
}

const SheetHeader = ({className, ...props}: React.HTMLAttributes<HTMLDivElement>) => (
	<div className={cn('flex flex-col gap-2', className)} {...props} />
)
SheetHeader.displayName = 'SheetHeader'

const SheetFooter = ({className, ...props}: React.HTMLAttributes<HTMLDivElement>) => (
	<div className={cn('flex flex-col-reverse sm:flex-row sm:justify-end sm:space-x-2', className)} {...props} />
)
SheetFooter.displayName = 'SheetFooter'

function SheetTitle({
	className,
	ref,
	...props
}: React.ComponentPropsWithoutRef<typeof SheetPrimitive.Title> & {
	ref?: React.Ref<React.ComponentRef<typeof SheetPrimitive.Title>>
}) {
	return (
		<SheetPrimitive.Title
			ref={ref}
			className={cn('text-24 font-bold -tracking-3 text-white/75 md:text-48 low:text-24', className)}
			{...props}
		/>
	)
}

function SheetDescription({
	className,
	ref,
	...props
}: React.ComponentPropsWithoutRef<typeof SheetPrimitive.Description> & {
	ref?: React.Ref<React.ComponentRef<typeof SheetPrimitive.Description>>
}) {
	return <SheetPrimitive.Description ref={ref} className={cn('text-sm text-neutral-400', className)} {...props} />
}

export {Sheet, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetTitle, SheetTrigger}
