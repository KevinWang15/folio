import { RequireAuth } from '@folio/host'
import { ReadingRoom } from '../ReadingRoom.jsx'

// Changes the element of Folio's own / route, and keeps the original reachable at /home/classic.
export function routes(input, next, ctx) {
  const routes = next(input)
  const home = routes.find(route => route.path === '/')
  return [
    ...routes.map(route => route.path === '/' ? { ...route, element: <RequireAuth><ReadingRoom ctx={ctx} /></RequireAuth> } : route),
    ...(home ? [{ path: '/home/classic', element: home.element }] : []),
  ]
}
