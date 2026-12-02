import {RouteObject} from 'react-router-dom'

import {ErrorBoundaryCardFallback} from '@/components/ui/error-boundary-card-fallback'
import {lazyWithPreload} from '@/utils/lazy-with-preload'

// Preloadable so a window warmed ahead renders without a Suspense fallback
export const AppStoreLayout = lazyWithPreload(() => import('@/features/app-store'))
export const Discover = lazyWithPreload(() => import('@/features/app-store/components/discover'))
export const Category = lazyWithPreload(() => import('@/features/app-store/components/category'))
export const AppPage = lazyWithPreload(() => import('@/features/app-store/components/app-page'))

// Rendered in the App Store window (modules/window-manager). The app page is a sibling of the store shell so
// it renders without the store header/search chrome, like a pushed detail view.
export const appStoreRoutes: RouteObject[] = [
	{
		path: 'app-store',
		element: <AppStoreLayout />,
		ErrorBoundary: ErrorBoundaryCardFallback,
		children: [
			{
				index: true,
				element: <Discover />,
				ErrorBoundary: ErrorBoundaryCardFallback,
			},
			{
				path: 'category/:categoryId',
				element: <Category />,
				ErrorBoundary: ErrorBoundaryCardFallback,
			},
		],
	},
	{
		path: 'app-store/:appId',
		element: <AppPage />,
		ErrorBoundary: ErrorBoundaryCardFallback,
	},
]
