import { sameSitePath } from '../lib/safeHref.ts'

type AnswerLink =
  | { kind: 'page'; to: string }
  | { kind: 'web' }
  | { kind: 'dead' }

const BROKEN_HOSTS = [
  /^(?:https?:)?\/\/(\/.*)$/i,
  /^\/(\/[^/].*)$/,
  /^(?:https?:)?\/\/[^/.?#]+(\/.*)$/i,
]

function answerLink(href: string, isPage?: (path: string) => boolean): AnswerLink {
  const path = sameSitePath(href)
  if (path !== null) return isPage?.(path) ? { kind: 'page', to: path } : { kind: 'dead' }
  for (const pattern of isPage ? BROKEN_HOSTS : []) {
    const broken = pattern.exec(href)?.[1]
    const meant = broken === undefined ? null : sameSitePath(broken)
    if (meant !== null && isPage!(meant)) return { kind: 'page', to: meant }
  }
  try {
    const url = new URL(href)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')) return { kind: 'web' }
  } catch { /* not a valid URL */ }
  return { kind: 'dead' }
}

/**
 * Where a link in an AI answer goes: a Folio page under `base` (the base path, `basePath()`), a real
 * http(s) URL as written, or null for anything else.
 */
export function answerHref(href: string, { isPage, base }: { isPage?: (path: string) => boolean; base: string }): string | null {
  const target = answerLink(href, isPage)
  if (target.kind === 'web') return href
  if (target.kind === 'dead') return null
  return base + target.to
}
