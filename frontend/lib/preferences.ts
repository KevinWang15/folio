import { useCallback, useEffect, useRef, useState } from 'react'
import type { Session } from '#shared/session.ts'
import { DEFAULT_SETTINGS, SETTINGS_PATH, type SettingsPatch, type UserSettings } from '#shared/settings.ts'
import type { BootSession } from '../session/bootSession.ts'
import { api, isAbortError } from '../api.ts'
import { applyLanguage } from '../i18n/language.ts'
import { msg } from '../i18n/messages.ts'
import { notify } from './notify.ts'
import { useResolvedTheme, type ThemeOrigin } from './theme.ts'

function saveSettings(body: SettingsPatch) {
  return api(SETTINGS_PATH, { method: 'PATCH', body, signal: AbortSignal.timeout(10_000) })
}

const browserThemeKey = 'folio.theme'

function guestSettings(): UserSettings {
  try {
    const theme = localStorage.getItem(browserThemeKey)
    if (theme === 'dark' || theme === 'light') return { ...DEFAULT_SETTINGS, theme }
  } catch { /* Storage may be disabled. */ }
  return DEFAULT_SETTINGS
}

// The sign-in screen remembers browser choices. Account settings are never
// copied to browser storage, including when impersonating another user.
export function useSessionPreferences(session: Session | null, boot: BootSession | null = null) {
  const userId = session?.user?.id ?? null
  const canRead = !!userId && session?.abilities.global.includes('setting.read')
  const canWrite = session?.abilities.global.includes('setting.write')
  // Settings fetched with the session before the first render (session/bootSession.ts) apply at once.
  const [current, setCurrent] = useState<{ userId: string | null; settings: UserSettings }>(() => {
    const bootUser = boot?.session.user?.id
    return bootUser ? { userId: bootUser, settings: boot.settings ?? DEFAULT_SETTINGS } : { userId: null, settings: guestSettings() }
  })
  const loadedFor = useRef<string | null>(boot?.session.user?.id ?? null)
  const waiting = current.userId !== userId
  const settings = waiting ? DEFAULT_SETTINGS : current.settings
  const originRef = useRef<ThemeOrigin>(undefined)
  const resolvedTheme = useResolvedTheme(settings.theme, originRef)

  useEffect(() => {
    if (!userId) {
      loadedFor.current = null
      const restore = () => setCurrent({ userId: null, settings: guestSettings() })
      let active = true
      void applyLanguage(null).then(() => { if (active) restore() })
      const onStorage = (event: StorageEvent) => {
        if (event.key === browserThemeKey || event.key === null) restore()
      }
      window.addEventListener('storage', onStorage)
      return () => {
        active = false
        window.removeEventListener('storage', onStorage)
      }
    }
    // Already loaded with the session at boot; a later change of account loads again.
    if (loadedFor.current === userId) return
    loadedFor.current = null
    const controller = new AbortController()
    const prefetched = boot?.session.user?.id === userId ? boot : null
    async function load() {
      let settings = prefetched?.settings ?? DEFAULT_SETTINGS
      if (canRead && !prefetched) {
        try {
          const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)])
          settings = await api<UserSettings>(SETTINGS_PATH, { signal })
        } catch (error) {
          if (controller.signal.aborted) return
          if (!isAbortError(error)) notify.warning(msg('Could not load your preferences. Using defaults for this session.'))
        }
      }
      if (controller.signal.aborted) return
      await applyLanguage(settings.language)
      if (!controller.signal.aborted) {
        loadedFor.current = userId
        setCurrent({ userId, settings })
      }
    }
    void load()
    return () => controller.abort()
  }, [userId, canRead, boot])

  const updateSettings = useCallback(async (patch: SettingsPatch, point?: ThemeOrigin) => {
    // An account language switch confirms a saved choice. An immediate reload
    // must see that same language, even when the settings request is slow.
    if (patch.language) {
      if (userId) {
        if (!canWrite) return
        await saveSettings(patch)
      }
      await applyLanguage(patch.language, !userId)
    }
    originRef.current = point
    setCurrent(prev => prev.userId === userId ? { userId, settings: { ...prev.settings, ...patch } } : prev)
    if (!userId && patch.theme) {
      try { localStorage.setItem(browserThemeKey, patch.theme) } catch { /* Session only. */ }
    }
    if (!userId || !canWrite || patch.language) return
    try {
      await saveSettings(patch)
    } catch (error) {
      if (!isAbortError(error)) notify.warning(msg('Applied in this browser, but Folio could not save the change to your account.'))
    }
  }, [userId, canWrite])

  return { waiting, settings, resolvedTheme, updateSettings }
}
