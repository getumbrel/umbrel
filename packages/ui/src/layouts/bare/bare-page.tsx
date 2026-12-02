import {DarkenLayer} from '@/components/darken-layer'
import {useIsWallpaperHoisted, Wallpaper} from '@/providers/wallpaper'

export function BarePage({children}: {children: React.ReactNode}) {
	// Under the app's shared wallpaper (see AppWallpaper) the blur and dimming
	// are already drawn, and drawing them again here would cut them away
	// with this page instead of lifting them
	const hoisted = useIsWallpaperHoisted()
	return (
		<>
			{!hoisted && <Wallpaper stayBlurred />}
			{!hoisted && <DarkenLayer />}
			<div className='relative flex min-h-[100dvh] flex-col items-center justify-between p-5 pt-[calc(20px+var(--safe-top))]'>
				{children}
			</div>
		</>
	)
}
