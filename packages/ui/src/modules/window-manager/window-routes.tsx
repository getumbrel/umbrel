// Every piece of React Router's internals the window layer leans on, kept in
// this one file.
//
// Why: a window renders its routes at a location of its own (the URL while it
// is in front, its last place while it animates out) inside a sheet that
// outlives any route, so it can't be an <Outlet/> of the data router. This file
// renders a window's routes the way the data router renders its own: with
// route ids, so `useNavigate()` inside a window is the data router's stable
// `navigate` (fixed identity, `flushSync`/`viewTransition` options honoured),
// and with each route's `ErrorBoundary` in force.
//
// What it relies on (React Router 6.30, which react-router-dom pins exactly):
// - `UNSAFE_useRoutesImpl(routes, location, dataRouterState)` from react-router,
//   and the fields of `dataRouterState` that `_renderMatches` and
//   `RenderErrorBoundary` read (`errors`, `matches`, `initialized`, `location`,
//   `revalidation`, `loaderData`).
// - `UNSAFE_RouteContext` (a window's routes start at the top, not under the
//   authenticated root), `UNSAFE_LocationContext` (the window's own location),
//   `UNSAFE_DataRouterContext` and `UNSAFE_NavigationContext` (whose `router.navigate`
//   and `navigator.push/replace/go` are wrapped so a window that isn't in front
//   can't move the URL).
// - The router resolving a relative `navigate` from a route id it knows: the
//   top-level router is given the same routes with the same ids, without
//   elements (`claimedRoutes`), so `fromRouteId` resolves exactly as it would.
// On an upgrade (v7 renames most of these and moves `useRoutesImpl`), this file
// is the one to revisit. If it breaks, the symptom is a window that renders
// nothing, or links inside windows that resolve against the wrong route.

import {createElement, useContext, useMemo, useState, type ComponentType} from 'react'
import {UNSAFE_useRoutesImpl as useRoutesImpl} from 'react-router'
import {
	NavigationType,
	UNSAFE_DataRouterContext,
	UNSAFE_LocationContext,
	UNSAFE_NavigationContext,
	UNSAFE_RouteContext,
	useNavigationType,
	type Location,
	type RouteObject,
} from 'react-router-dom'

import {ErrorBoundaryCardFallback} from '@/components/ui/error-boundary-card-fallback'

import {SECTION_ROUTES} from './section-routes'
import {isSheetWindow, type WindowId} from './sections'
import {useWindowStore} from './store'

/**
 * A window's routes as the data router would hold them: ids, elements made
 * from `Component`, error elements from `ErrorBoundary`. A window's top-level
 * routes that have no boundary of their own get the card a route error shows
 * elsewhere in a window, so an error is always caught inside the window.
 */
function toDataRoutes(routes: RouteObject[], prefix: string, top: boolean): RouteObject[] {
	return routes.map((route, index) => {
		const id = `${prefix}-${index}`
		const Boundary: ComponentType | undefined = route.ErrorBoundary ?? (top ? ErrorBoundaryCardFallback : undefined)
		const base = {
			id,
			path: route.path,
			caseSensitive: route.caseSensitive,
			element: route.Component ? createElement(route.Component) : route.element,
			errorElement: Boundary ? createElement(Boundary) : route.errorElement,
			hasErrorBoundary: Boundary !== undefined || route.errorElement != null,
		}
		if (route.index) return {...base, index: true}
		return {...base, children: route.children ? toDataRoutes(route.children, id, false) : undefined}
	})
}

const DATA_ROUTES: Partial<Record<WindowId, RouteObject[]>> = Object.fromEntries(
	Object.entries(SECTION_ROUTES).map(([id, routes]) => [id, toDataRoutes(routes ?? [], `window:${id}`, true)]),
)

/**
 * The windows' routes for the top-level router: the same paths and ids with
 * nothing to render. The router learns which paths the windows have pages for
 * (anything else is not found) and can resolve a window's relative links by
 * route id, while the pages themselves render in the window host.
 */
export function claimedRoutes(): RouteObject[] {
	const strip = (routes: RouteObject[]): RouteObject[] =>
		routes.map((route) =>
			route.index
				? {id: route.id, index: true, element: null}
				: {
						id: route.id,
						path: route.path,
						caseSensitive: route.caseSensitive,
						element: null,
						children: route.children ? strip(route.children) : undefined,
					},
		)
	return Object.values(DATA_ROUTES).flatMap((routes) => strip(routes ?? []))
}

/** Whether `id` is the window in front right now: the store, not a render that may lag it */
function isFront(id: WindowId) {
	const {target, contentKey} = useWindowStore.getState()
	return isSheetWindow(target) && contentKey === id
}

function dropped(id: WindowId, what: string, to: unknown) {
	if (import.meta.env.DEV) console.warn(`[window-manager] ${id} is not in front; dropped ${what}`, to)
}

/**
 * The router and navigator, for a window that may only move the URL while it is
 * in front. A window rendered ahead or on its way out still runs its effects,
 * and an effect that writes to the URL (a search syncing `?q=`, a redirect)
 * would otherwise move the real URL back to it, reopening it under whatever the
 * person just went to. Those navigations go nowhere.
 */
function useFrontOnlyRouting(id: WindowId) {
	const dataRouter = useContext(UNSAFE_DataRouterContext)
	const navigation = useContext(UNSAFE_NavigationContext)

	const guardedDataRouter = useMemo(() => {
		if (!dataRouter) return dataRouter
		const {router} = dataRouter
		const navigate = ((...args: unknown[]) => {
			if (isFront(id)) return (router.navigate as (...args: unknown[]) => Promise<void>)(...args)
			dropped(id, 'router.navigate', args[0])
			return Promise.resolve()
		}) as typeof router.navigate
		// Everything else (state, subscribe, createHref, …) is the router's own
		const guardedRouter = new Proxy(router, {
			get: (target, key) => {
				if (key === 'navigate') return navigate
				const value = Reflect.get(target, key, target)
				return typeof value === 'function' ? value.bind(target) : value
			},
		})
		return {...dataRouter, router: guardedRouter}
	}, [dataRouter, id])

	const guardedNavigation = useMemo(() => {
		const {navigator} = navigation
		const guard =
			<Args extends unknown[]>(method: string, go: (...args: Args) => void) =>
			(...args: Args) => {
				if (isFront(id)) return go(...args)
				dropped(id, `navigator.${method}`, args[0])
			}
		return {
			...navigation,
			navigator: {
				...navigator,
				push: guard('push', navigator.push.bind(navigator)),
				replace: guard('replace', navigator.replace.bind(navigator)),
				go: guard('go', navigator.go.bind(navigator)),
			},
		}
	}, [navigation, id])

	return {guardedDataRouter, guardedNavigation}
}

// A window's routes start a tree of their own, not under the authenticated root
const topLevelRouteContext = {outlet: null, matches: [], isDataRoute: true}

function Routes({id, location}: {id: WindowId; location: Location}) {
	// What `_renderMatches` and `RenderErrorBoundary` read from the router's state:
	// no loader data or errors (these routes have no loaders), and the window's own
	// location, so a route error resets when the window moves on
	const state = useMemo(
		() => ({errors: null, matches: [], initialized: true, location, revalidation: 'idle', loaderData: {}}),
		[location],
	)
	return useRoutesImpl(DATA_ROUTES[id] ?? [], undefined, state as never)
}

/**
 * One window's routes, at the window's own location. A location that arrives
 * while the window is in front comes with the navigation's real kind (the App
 * Store search reads it); one that arrives otherwise (rendered ahead) is a POP.
 */
export function WindowRoutes({id, location, front}: {id: WindowId; location: Location; front: boolean}) {
	const navigationType = useNavigationType()
	// The kind is taken when the location changes, and kept with it: a window that
	// stops being in front (and so would report a POP) keeps the very same context
	// value, so leaving re-renders nothing in it that reads the location. (Kept as
	// state adjusted while rendering, so a render React throws away leaves no trace)
	const [current, setCurrent] = useState(() => ({location, type: front ? navigationType : NavigationType.Pop}))
	if (current.location !== location) setCurrent({location, type: front ? navigationType : NavigationType.Pop})
	const type = current.location === location ? current.type : front ? navigationType : NavigationType.Pop
	const locationValue = useMemo(() => ({location, navigationType: type}), [location, type])
	const {guardedDataRouter, guardedNavigation} = useFrontOnlyRouting(id)

	return (
		<UNSAFE_DataRouterContext.Provider value={guardedDataRouter}>
			<UNSAFE_NavigationContext.Provider value={guardedNavigation}>
				<UNSAFE_RouteContext.Provider value={topLevelRouteContext}>
					<UNSAFE_LocationContext.Provider value={locationValue}>
						<Routes id={id} location={location} />
					</UNSAFE_LocationContext.Provider>
				</UNSAFE_RouteContext.Provider>
			</UNSAFE_NavigationContext.Provider>
		</UNSAFE_DataRouterContext.Provider>
	)
}
