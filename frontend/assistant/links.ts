import { sameSitePath } from '../lib/safeHref.ts'

type AnswerLink =
  | { kind: 'page'; to: string; repaired: boolean }
  | { kind: 'web' }
  | { kind: 'dead' }

const BROKEN_HOSTS = [
  /^(?:https?:)?\/\/(\/.*)$/i,
  /^\/(\/[^/].*)$/,
  /^(?:https?:)?\/\/[^/.?#]+(\/.*)$/i,
]

function answerLink(href: string, isPage?: (path: string) => boolean): AnswerLink {
  const path = sameSitePath(href)
  if (path !== null) return isPage?.(path) ? { kind: 'page', to: path, repaired: false } : { kind: 'dead' }
  for (const pattern of isPage ? BROKEN_HOSTS : []) {
    const broken = pattern.exec(href)?.[1]
    const meant = broken === undefined ? null : sameSitePath(broken)
    if (meant !== null && isPage!(meant)) return { kind: 'page', to: meant, repaired: true }
  }
  try {
    const url = new URL(href)
    if ((url.protocol === 'https:' || url.protocol === 'http:') && url.hostname.includes('.')) return { kind: 'web' }
  } catch { /* not a valid URL */ }
  return { kind: 'dead' }
}

/** Validates links produced in AI answers: allows in-app Folio pages and real http(s) URLs only. */
export function answerHref(href: string, options: { isPage?: (path: string) => boolean; base?: string } = {}): string | null {
  const target = answerLink(href, options.isPage)
  if (target.kind === 'web') return href
  if (target.kind === 'dead') return null
  const base = options.base ?? '/'
  return base === '/' ? target.to : base.replace(/\/$/, '') + target.to
}
