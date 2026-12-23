import { useSyncExternalStore } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'
export type AccentName = 'indigo' | 'blue' | 'emerald' | 'fuchsia' | 'rose' | 'amber' | 'slate'

export const ACCENTS: readonly { id: AccentName; label: string }[] = [
  { id: 'indigo', label: 'Indigo' },
  { id: 'blue', label: 'Blue' },
  { id: 'emerald', label: 'Emerald' },
  { id: 'fuchsia', label: 'Fuchsia' },
  { id: 'rose', label: 'Rose' },
  { id: 'amber', label: 'Amber' },
  { id: 'slate', label: 'Slate' },
]

const THEME_KEY = 'folio.theme'
const ACCENT_KEY = 'folio.accent'

const listeners = new Set<() => void>()
const notify = () => { for (const fn of listeners) fn() }

export function getStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch { /* ignore */ }
  return 'system'
}

export function getStoredAccent(): AccentName {
  try {
    const v = localStorage.getItem(ACCENT_KEY) as AccentName | null
    if (v && ACCENTS.some(a => a.id === v)) return v
  } catch { /* ignore */ }
  return 'indigo'
}

export function resolveTheme(theme: ThemeMode): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

let currentTheme: ThemeMode = typeof window !== 'undefined' ? getStoredTheme() : 'system'
let currentAccent: AccentName = typeof window !== 'undefined' ? getStoredAccent() : 'indigo'

function applyThemeDom(theme: ThemeMode): void {
  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-fl-theme')
  else root.setAttribute('data-fl-theme', theme)
  // Keep Markora's dark-mode contrast rules (`[data-mdw-theme="dark"]`) strictly in sync.
  root.setAttribute('data-mdw-theme', resolveTheme(theme))
}

function applyAccentDom(accent: AccentName): void {
  const root = document.documentElement
  if (accent === 'indigo') root.removeAttribute('data-fl-accent')
  else root.setAttribute('data-fl-accent', accent)
}

if (typeof window !== 'undefined') {
  applyThemeDom(currentTheme)
  applyAccentDom(currentAccent)

  const mq = window.matchMedia('(prefers-color-scheme: dark)')
  mq.addEventListener('change', () => {
    if (currentTheme === 'system') {
      applyThemeDom('system')
      notify()
    }
  })

  window.addEventListener('storage', event => {
    if (event.key === THEME_KEY || event.key === null) {
      currentTheme = getStoredTheme()
      applyThemeDom(currentTheme)
      notify()
    }
    if (event.key === ACCENT_KEY || event.key === null) {
      currentAccent = getStoredAccent()
      applyAccentDom(currentAccent)
      notify()
    }
  })
}

function withTransition(apply: () => void, origin?: { x: number; y: number }): void {
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> }
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!doc.startViewTransition || reduced || !origin) {
    apply()
    return
  }
  const transition = doc.startViewTransition(apply)
  const maxRadius = Math.hypot(
    Math.max(origin.x, window.innerWidth - origin.x),
    Math.max(origin.y, window.innerHeight - origin.y),
  )
  void transition.ready
    .then(() => {
      document.documentElement.animate(
        { clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${maxRadius}px at ${origin.x}px ${origin.y}px)`] },
        { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' },
      )
    })
    .catch(() => undefined)
}

export function switchTheme(theme: ThemeMode, origin?: { x: number; y: number }): void {
  const prevResolved = resolveTheme(currentTheme)
  const nextResolved = resolveTheme(theme)
  currentTheme = theme
  try {
    if (theme === 'system') localStorage.removeItem(THEME_KEY)
    else localStorage.setItem(THEME_KEY, theme)
  } catch { /* ignore */ }
  const apply = () => {
    applyThemeDom(theme)
    notify()
  }
  if (prevResolved === nextResolved) apply()
  else withTransition(apply, origin)
}

export function switchAccent(accent: AccentName, origin?: { x: number; y: number }): void {
  const changed = currentAccent !== accent
  currentAccent = accent
  try {
    if (accent === 'indigo') localStorage.removeItem(ACCENT_KEY)
    else localStorage.setItem(ACCENT_KEY, accent)
  } catch { /* ignore */ }
  const apply = () => {
    applyAccentDom(accent)
    notify()
  }
  if (!changed) apply()
  else withTransition(apply, origin)
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useTheme(): ThemeMode {
  return useSyncExternalStore(subscribe, () => currentTheme)
}

export function useAccent(): AccentName {
  return useSyncExternalStore(subscribe, () => currentAccent)
}
