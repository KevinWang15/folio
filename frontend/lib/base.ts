/**
 * Sub-path deployment helpers reading `<meta name="base-path" content="..." />`.
 * Normalized to `""` when hosted at root, or `"/folio"` (no trailing slash) under a prefix.
 */
let cached: string | null = null

export function basePath(): string {
  if (cached !== null) return cached
  if (typeof document === 'undefined') {
    cached = ''
    return cached
  }
  const raw = document.querySelector<HTMLMetaElement>('meta[name="base-path"]')?.content?.trim() ?? '/'
  if (!raw || raw === '/') {
    cached = ''
    return cached
  }
  cached = `/${raw.replace(/^\/+|\/+$/g, '')}`
  return cached
}

export function withBase(path: string): string {
  const prefix = basePath()
  if (!prefix) return path
  if (!path.startsWith('/')) return path
  if (path === prefix || path.startsWith(`${prefix}/`)) return path
  return `${prefix}${path}`
}
