import { msg } from '../i18n/messages.ts'
import type { ComponentProps } from 'react'
import { syncPreferences } from '../lib/preferences.ts'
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
      label={isDark ? msg('Switch to light theme') : msg('Switch to dark theme')}
      size={size}
      onClick={e => {
        const mode = toggleTheme({ x: e.clientX, y: e.clientY })
        if (persist) return syncPreferences({ theme: mode })
      }}
    />
  )
}
