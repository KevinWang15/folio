import type { ComponentProps } from 'react'
import { api } from '../api.ts'
import { resolveTheme, toggleTheme, useTheme } from '../lib/theme.ts'
import { IconButton } from '../ui/index.ts'

/** Single light/dark toggle (first visit follows the OS). `persist` saves the choice to the signed-in user's settings. */
export function ThemeToggle({
  persist = false,
  size = 'sm',
}: {
  persist?: boolean
  size?: ComponentProps<typeof IconButton>['size']
}) {
  const isDark = resolveTheme(useTheme()) === 'dark'
  return (
    <IconButton
      icon={isDark ? 'sun' : 'moon'}
      label={isDark ? 'Switch to light theme' : 'Switch to dark theme'}
      size={size}
      onClick={e => {
        const mode = toggleTheme({ x: e.clientX, y: e.clientY })
        if (persist) return api('/api/settings', { method: 'PATCH', body: { theme: mode } }).catch(() => undefined)
      }}
    />
  )
}
