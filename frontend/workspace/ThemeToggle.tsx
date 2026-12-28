import type { ComponentProps } from 'react'
import { msg } from '../i18n/messages.ts'
import { toggledTheme } from '../lib/theme.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { IconButton } from '../ui/index.ts'

export function ThemeToggle({ size = 'sm' }: { size?: ComponentProps<typeof IconButton>['size'] }) {
  const { resolvedTheme, updateSettings, loading } = useSession()
  const isDark = resolvedTheme === 'dark'
  return (
    <IconButton
      icon={isDark ? 'sun' : 'moon'}
      label={isDark ? msg('Switch to light theme') : msg('Switch to dark theme')}
      size={size}
      disabled={loading}
      onClick={e => updateSettings({ theme: toggledTheme(isDark) }, { x: e.clientX, y: e.clientY })}
    />
  )
}
