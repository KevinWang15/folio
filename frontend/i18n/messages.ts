import { useSyncExternalStore } from 'react'
import { defaultMessageFor, type ErrorAnswer } from '#shared/errors.ts'
import { IntlMessageFormat } from 'intl-messageformat'
import { resolveLocale, type LanguagePreference, type Locale } from '#shared/locale.ts'

type Catalog = Readonly<Record<string, string>>
const loaders = {
  en: async () => ({}),
  'zh-CN': async () => (await import('./zh-CN.ts')).default,
  ja: async () => (await import('./ja.ts')).default,
} satisfies Record<Locale, () => Promise<Catalog>>

// One browser tab has one UI language. React and imperative editor menus read
// the same snapshot. Switching catalogs never remounts the document or a form.
const subscribers = new Set<() => void>()
export function subscribe(listener: () => void) {
  subscribers.add(listener)
  return () => { subscribers.delete(listener) }
}
let current: { preference: LanguagePreference; locale: Locale; catalog: Catalog } = {
  preference: 'system', locale: 'en', catalog: {},
}
let revision = 0
const formats = new Map<string, IntlMessageFormat>()
export function useLanguage() {
  return useSyncExternalStore(subscribe, () => current)
}
export const getLocale = () => current.locale

export const getPreference = () => current.preference

export async function setLanguage(preference: LanguagePreference, languages: readonly string[]) {
  const ticket = ++revision
  let locale = resolveLocale(preference, languages)
  let catalog: Catalog
  try {
    catalog = await loaders[locale]()
  } catch {
    // A stale tab may reference a chunk from a previous deployment.
    locale = 'en'
    catalog = {}
  }
  if (ticket !== revision) return
  if (current.locale === locale && current.preference === preference) return
  current = { preference, locale, catalog }
  formats.clear()
  for (const listener of subscribers) listener()
}

// English source messages are the ids. Only application-owned literal strings
// are keys. Untrusted names, titles and counts are always data, never patterns.
export function msg(id: string, values?: Record<string, string | number>): string {
  const pattern = Object.hasOwn(current.catalog, id) ? current.catalog[id] : id
  if (!values) return pattern
  let format = formats.get(pattern)
  if (!format) {
    format = new IntlMessageFormat(pattern, current.locale, undefined, { ignoreTag: true })
    formats.set(pattern, format)
  }
  return String(format.format(values))
}

// Translate a known default by code. Preserve actionable server-specific
// detail and never interpret arbitrary response text as a message pattern.
export function localizeError({ code, error }: Partial<ErrorAnswer>) {
  if (!code || !error || defaultMessageFor(code) !== error) return error
  return current.catalog[error] ?? error
}
