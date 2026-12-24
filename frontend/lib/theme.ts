import { useSyncExternalStore } from 'react'

export type ThemeMode = 'system' | 'light' | 'dark'

const THEME_KEY = 'folio.theme'

const listeners = new Set<() => void>()
const notify = () => { for (const fn of listeners) fn() }

function getStoredTheme(): ThemeMode {
  try {
    const v = localStorage.getItem(THEME_KEY)
    if (v === 'light' || v === 'dark' || v === 'system') return v
  } catch { /* ignore */ }
  return 'system'
}

export function resolveTheme(theme: ThemeMode): 'light' | 'dark' {
  if (theme === 'light' || theme === 'dark') return theme
  if (typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches) {
    return 'dark'
  }
  return 'light'
}

let currentTheme: ThemeMode = typeof window !== 'undefined' ? getStoredTheme() : 'system'

function applyThemeDom(theme: ThemeMode): void {
  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-fl-theme')
  else root.setAttribute('data-fl-theme', theme)
  // Keep Markora's dark-mode contrast rules (`[data-mdw-theme="dark"]`) strictly in sync.
  root.setAttribute('data-mdw-theme', resolveTheme(theme))
}

if (typeof window !== 'undefined') {
  applyThemeDom(currentTheme)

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

/**
 * One-button light/dark switch. A first visit follows the OS; toggling flips the visible theme and
 * stores an explicit override only when it differs from the OS preference, so toggling back to match
 * the OS resumes following it. Returns the stored mode (for server persistence).
 */
export function toggleTheme(origin?: { x: number; y: number }): ThemeMode {
  const next = resolveTheme(currentTheme) === 'dark' ? 'light' : 'dark'
  const mode: ThemeMode = next === resolveTheme('system') ? 'system' : next
  switchTheme(mode, origin)
  return mode
}

const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => { listeners.delete(fn) }
}

export function useTheme(): ThemeMode {
  return useSyncExternalStore(subscribe, () => currentTheme)
}
