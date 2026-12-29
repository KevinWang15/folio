/** Addresses of Folio's own pages, as router paths without the base path. */
export const docPage = (id: string, options: { comment?: string } = {}) =>
  `/docs/${encodeURIComponent(id)}${options.comment ? `?comment=${encodeURIComponent(options.comment)}` : ''}`
export const spacePage = (id: string) => `/spaces/${encodeURIComponent(id)}`
export const orgNodePage = (id: string) => `/admin/organizations?node=${encodeURIComponent(id)}`
/** Sign-in, coming back to `returnTo` afterwards. */
export const signInPage = (returnTo = '/') =>
  returnTo === '/' ? '/login' : `/login?returnTo=${encodeURIComponent(returnTo)}`
