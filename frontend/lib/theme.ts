export type ThemeMode = 'system' | 'light' | 'dark'
export type AccentName = 'indigo' | 'blue' | 'emerald' | 'fuchsia' | 'rose' | 'amber' | 'slate'

export const ACCENTS: readonly { id: AccentName; label: string; color: string }[] = [
  { id: 'indigo', label: 'Indigo', color: '#4f46e5' },
  { id: 'blue', label: 'Blue', color: '#2563eb' },
  { id: 'emerald', label: 'Emerald', color: '#047857' },
  { id: 'fuchsia', label: 'Fuchsia', color: '#c026d3' },
  { id: 'rose', label: 'Rose', color: '#e11d48' },
  { id: 'amber', label: 'Amber', color: '#f59e0b' },
  { id: 'slate', label: 'Slate', color: '#334155' },
]

const THEME_KEY = 'folio.theme'
const ACCENT_KEY = 'folio.accent'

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

function applyThemeDom(theme: ThemeMode): void {
  const root = document.documentElement
  if (theme === 'system') root.removeAttribute('data-fl-theme')
  else root.setAttribute('data-fl-theme', theme)
}

function applyAccentDom(accent: AccentName): void {
  const root = document.documentElement
  if (accent === 'indigo') root.removeAttribute('data-fl-accent')
  else root.setAttribute('data-fl-accent', accent)
}

export function switchTheme(theme: ThemeMode, origin?: { x: number; y: number }): void {
  try { localStorage.setItem(THEME_KEY, theme) } catch { /* ignore */ }
  const doc = document as Document & {
    startViewTransition?: (cb: () => void) => { ready: Promise<void> }
  }
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
  if (!doc.startViewTransition || reduced || !origin) {
    applyThemeDom(theme)
    return
  }
  const transition = doc.startViewTransition(() => applyThemeDom(theme))
  const maxRadius = Math.hypot(
    Math.max(origin.x, window.innerWidth - origin.x),
    Math.max(origin.y, window.innerHeight - origin.y),
  )
  void transition.ready.then(() => {
    document.documentElement.animate(
      { clipPath: [`circle(0px at ${origin.x}px ${origin.y}px)`, `circle(${maxRadius}px at ${origin.x}px ${origin.y}px)`] },
      { duration: 360, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', pseudoElement: '::view-transition-new(root)' },
    )
  }).catch(() => undefined)
}

export function switchAccent(accent: AccentName): void {
  try { localStorage.setItem(ACCENT_KEY, accent) } catch { /* ignore */ }
  applyAccentDom(accent)
}
