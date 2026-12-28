import { useLayoutEffect, useSyncExternalStore, type RefObject } from 'react'
import type { UserSettings } from '#shared/settings.ts'

type ThemeMode = UserSettings['theme']
export type ThemeOrigin = { x: number; y: number }

const media = typeof window === 'undefined' ? null : window.matchMedia('(prefers-color-scheme: dark)')
const systemTheme = () => media?.matches ? 'dark' : 'light'

function subscribe(listener: () => void) {
  media?.addEventListener('change', listener)
  return () => media?.removeEventListener('change', listener)
}

// Toggling back to the current OS color resumes following the device.
export function toggledTheme(isDark: boolean): ThemeMode {
  const next = isDark ? 'light' : 'dark'
  return next === systemTheme() ? 'system' : next
}

export function useResolvedTheme(theme: ThemeMode, originRef: RefObject<ThemeOrigin | undefined>) {
  const os = useSyncExternalStore(subscribe, systemTheme)
  const resolved = theme === 'system' ? os : theme
  useLayoutEffect(() => {
    const root = document.documentElement
    const point = originRef.current
    originRef.current = undefined
    withTransition(() => {
      if (theme === 'system') root.removeAttribute('data-fl-theme')
      else root.setAttribute('data-fl-theme', theme)
      root.setAttribute('data-mdw-theme', resolved)
    }, point)
  }, [theme, resolved, originRef])
  return resolved
}

function withTransition(apply: () => void, origin?: ThemeOrigin): void {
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
