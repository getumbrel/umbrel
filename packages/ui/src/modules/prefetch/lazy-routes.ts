import {lazyWithPreload} from '@/utils/lazy-with-preload'

// Route components the router renders lazily and the window warm-up preloads.
// They live here rather than in router.tsx so warming them doesn't import the
// router (which imports the dock, which warms them).
export const CommunityAppStoreHome = lazyWithPreload(() => import('@/routes/community-app-store'))
export const CommunityAppPage = lazyWithPreload(() => import('@/routes/community-app-store/app-page'))
export const EditWidgetsPage = lazyWithPreload(() => import('@/routes/edit-widgets'))
