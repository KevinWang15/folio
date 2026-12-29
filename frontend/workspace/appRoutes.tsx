import { createContext, useContext, type ReactNode } from 'react'
import { matchRoutes, Navigate, type RouteObject } from 'react-router'
import type { RouteDefinition } from '../plugins/types.ts'
import { RequireAuth } from '../session/RequireAuth.tsx'

/** Every page Folio routes, after plugins, for code that shows pages itself (PageView). */
export const AppRoutesContext = createContext<readonly RouteDefinition[]>([])

export function useAppRoutes(): readonly RouteDefinition[] {
  return useContext(AppRoutesContext)
}

/** A route's element as Folio renders it: pages for signed-in people go through RequireAuth. */
export function routeElement(route: RouteDefinition): ReactNode {
  return route.signedIn ? <RequireAuth>{route.element}</RequireAuth> : route.element
}

/**
 * Folio's route tree. Pages with the whole screen stand alone; every framed page is a child of one route
 * whose element is `frame`, so the frame stays mounted from page to page. Unknown addresses go Home.
 */
export function routeTree(routes: readonly RouteDefinition[], frame: ReactNode): RouteObject[] {
  const object = (route: RouteDefinition): RouteObject => ({ path: route.path, element: routeElement(route) })
  return [
    ...routes.filter(route => route.frame === false).map(object),
    { element: frame, children: routes.filter(route => route.frame !== false).map(object) },
    { path: '*', element: <Navigate to="/" replace /> },
  ]
}

/** Whether the framed page at `pathname` is only for signed-in people. */
export function isSignedInPage(routes: readonly RouteDefinition[], pathname: string): boolean {
  const framed = routes.filter(route => route.frame !== false).map(route => ({ path: route.path, signedIn: route.signedIn }))
  return Boolean(matchRoutes(framed, pathname)?.at(-1)?.route.signedIn)
}
