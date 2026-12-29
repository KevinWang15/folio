import { createContext, useContext, type ReactNode } from 'react'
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
