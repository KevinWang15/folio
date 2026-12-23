const SITE = 'https://folio.invalid'

/**
 * Resolves a same-site path ("/docs/...") as a browser would, returning null when the input
 * is not a relative path or attempts to escape the origin (e.g. "//evil.com" or "/\evil.com").
 */
export function sameSitePath(href: string): string | null {
  if (!href.startsWith('/')) return null
  try {
    const url = new URL(href, SITE)
    return url.origin === SITE ? url.pathname + url.search + url.hash : null
  } catch {
    return null
  }
}

/** Allows same-site paths and http(s)/mailto URLs; rejects javascript:/data: schemes. */
export function safeHref(href: string): string | null {
  if (href.startsWith('/')) return sameSitePath(href)
  try {
    const url = new URL(href)
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ? url.toString() : null
  } catch {
    return null
  }
}
