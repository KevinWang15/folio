import { parsePath, type Navigator, type Path, type To } from 'react-router'

/** Where a page view is: what PageView's `location` and `onNavigate` use. */
export type ViewLocation = Pick<Path, 'pathname' | 'search' | 'hash'>

const asLocation = (to: To): ViewLocation => {
  const { pathname = '/', search = '', hash = '' } = typeof to === 'string' ? parsePath(to) : to
  return { pathname, search, hash }
}

/**
 * The navigator for pages inside a view. Links and navigate() inside stay in the view: they go to `onNavigate`
 * instead of the app's history. Addresses for links, and going back and forward, are the app's.
 */
export function viewNavigator(app: Navigator, onNavigate: (to: ViewLocation, options: { replace: boolean }) => void): Navigator {
  return {
    createHref: to => app.createHref(to),
    encodeLocation: app.encodeLocation && (to => app.encodeLocation!(to)),
    go: delta => app.go(delta),
    push: to => onNavigate(asLocation(to), { replace: false }),
    replace: to => onNavigate(asLocation(to), { replace: true }),
  }
}
