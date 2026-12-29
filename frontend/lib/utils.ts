import { getLocale, msg } from '../i18n/messages.ts'

export function cx(...parts: Array<string | false | null | undefined>): string {
  return parts.filter(Boolean).join(' ')
}

export function initials(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return '?'
  if (words.length === 1) return words[0].slice(0, 2).toUpperCase()
  return `${words[0][0]}${words.at(-1)![0]}`.toUpperCase()
}

const AVATAR_COLORS = ['#4f46e5', '#2563eb', '#047857', '#0891b2', '#7c3aed', '#c026d3', '#e11d48', '#d97706']

export function avatarColor(seed: string): string {
  let hash = 0
  for (let i = 0; i < seed.length; i++) hash = (hash * 31 + seed.charCodeAt(i)) | 0
  return AVATAR_COLORS[Math.abs(hash) % AVATAR_COLORS.length]!
}

export function formatRelativeTime(iso: string): string {
  const date = new Date(iso)
  const diffSec = Math.round((Date.now() - date.getTime()) / 1000)
  if (diffSec < 45) return msg('Just now')
  const relative = new Intl.RelativeTimeFormat(getLocale(), { style: 'short' })
  const diffMin = Math.round(diffSec / 60)
  if (diffMin < 60) return relative.format(-diffMin, 'minute')
  const diffHr = Math.round(diffMin / 60)
  if (diffHr < 24) return relative.format(-diffHr, 'hour')
  const diffDay = Math.round(diffHr / 24)
  if (diffDay < 7) return relative.format(-diffDay, 'day')
  return date.toLocaleDateString(getLocale(), { month: 'short', day: 'numeric', year: date.getFullYear() !== new Date().getFullYear() ? 'numeric' : undefined })
}

/** A day such as "Jan 28, 2027", in the interface language. */
export function formatDate(iso: string): string {
  return new Date(iso).toLocaleDateString(getLocale(), { year: 'numeric', month: 'short', day: 'numeric' })
}

export function formatDateTime(iso: string): string {
  return new Date(iso).toLocaleString(getLocale(), {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  })
}

export async function copyToClipboard(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text)
    return true
  } catch {
    return false
  }
}

export function prefersReducedMotion(): boolean {
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

/** `url` with `key=value` added to its query, before any `#fragment`. */
export function appendQueryParam(url: string, key: string, value: string): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : ''
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`
}
