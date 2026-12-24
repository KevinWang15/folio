import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IMPERSONATION_PATH,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  type Session,
} from '#shared/session.ts'
import type { GlobalCapability, OrganizationCapability } from '#shared/capabilities.ts'
import { api, endSession, onUnauthorized } from '../api.ts'
import { clearCachedConnection } from '../assistant/keyStore.ts'
import { withBase } from '../lib/base.ts'
import { ACCENTS, switchAccent, switchTheme, type AccentName, type ThemeMode } from '../lib/theme.ts'

interface SessionContextValue {
  loading: boolean
  loadError: string | null
  session: Session | null
  refresh: () => Promise<void>
  signInPassword: (username: string, password: string) => Promise<Session>
  signOut: () => Promise<void>
  impersonate: (userId: string) => Promise<void>
  stopImpersonating: () => Promise<void>
  canGlobal: (cap: GlobalCapability) => boolean
  canAnyOrg: (cap: OrganizationCapability) => boolean
}

const SessionContext = createContext<SessionContextValue | null>(null)

export function SessionProvider({ children }: { children: ReactNode }) {
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [session, setSession] = useState<Session | null>(null)
  const refreshSeqRef = useRef(0)
  const lastUsernameRef = useRef<string | null>(null)
  const hydratedSettingsUserRef = useRef<string | null>(null)

  const syncUsernameChange = useCallback((nextUsername: string | null) => {
    const prev = lastUsernameRef.current
    if (prev && prev !== nextUsername) clearCachedConnection(prev)
    lastUsernameRef.current = nextUsername
  }, [])

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    setLoadError(null)
    try {
      const data = await api<Session>(SESSION_PATH)
      if (refreshSeqRef.current !== seq) return
      syncUsernameChange(data.user?.username ?? null)
      setSession(data)
      setLoading(false)
    } catch (err) {
      if (refreshSeqRef.current !== seq) return
      if (err instanceof DOMException && err.name === 'AbortError') return
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Folio server.')
      setLoading(false)
    }
  }, [syncUsernameChange])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void refresh() })
    return () => { active = false }
  }, [refresh])

  useEffect(() => {
    return onUnauthorized(() => {
      syncUsernameChange(null)
      endSession()
      void refresh()
    })
  }, [refresh, syncUsernameChange])

  // Hydrate server-persisted settings once per signed-in user when the browser has no explicit local override.
  const signedInUserId = session?.user?.id ?? null
  useEffect(() => {
    if (!signedInUserId || hydratedSettingsUserRef.current === signedInUserId) return
    hydratedSettingsUserRef.current = signedInUserId
    const abort = new AbortController()
    void api<{ theme?: ThemeMode; accent?: AccentName; sidebarCollapsed?: boolean; editorWidth?: 'normal' | 'wide' }>(
      '/api/settings',
      { signal: abort.signal },
    )
      .then(s => {
        if (abort.signal.aborted) return
        try {
          if (!localStorage.getItem('folio.theme') && (s.theme === 'light' || s.theme === 'dark')) {
            switchTheme(s.theme)
          }
          if (!localStorage.getItem('folio.accent') && s.accent && ACCENTS.some(a => a.id === s.accent)) {
            switchAccent(s.accent)
          }
          if (localStorage.getItem('folio.sidebar') === null && typeof s.sidebarCollapsed === 'boolean') {
            localStorage.setItem('folio.sidebar', s.sidebarCollapsed ? 'collapsed' : 'open')
            window.dispatchEvent(new Event('folio:settings-hydrated'))
          }
          if (localStorage.getItem('folio.editorWidth') === null && (s.editorWidth === 'normal' || s.editorWidth === 'wide')) {
            localStorage.setItem('folio.editorWidth', s.editorWidth)
            window.dispatchEvent(new Event('folio:settings-hydrated'))
          }
        } catch { /* ignore */ }
      })
      .catch(() => undefined)
    return () => abort.abort()
  }, [signedInUserId])

  const signInPassword = useCallback(async (username: string, password: string) => {
    const prev = lastUsernameRef.current
    const next = await api<Session>(PASSWORD_SESSION_PATH, { method: 'POST', body: { username, password } })
    const nextUsername = next.user?.username ?? null
    if (prev && prev !== nextUsername) {
      endSession()
      clearCachedConnection(prev)
    }
    lastUsernameRef.current = nextUsername
    setSession(next)
    return next
  }, [])

  // Full reload on sign-out & impersonation switches guarantees zero cross-user data contamination
  // (clears WorkspaceProvider trees, active Markora docs, Yjs WebSockets, and Ask AI memory).
  const signOut = useCallback(async () => {
    const prevUser = session?.user?.username ?? null
    await api<Session>(SESSION_PATH, { method: 'DELETE' })
    endSession()
    clearCachedConnection(prevUser)
    window.location.assign(withBase('/login'))
  }, [session?.user?.username])

  const impersonate = useCallback(async (userId: string) => {
    const prevUser = session?.user?.username ?? null
    await api<Session>(IMPERSONATION_PATH, { method: 'PUT', body: { userId } })
    endSession()
    clearCachedConnection(prevUser)
    window.location.assign(withBase('/'))
  }, [session?.user?.username])

  const stopImpersonating = useCallback(async () => {
    const prevUser = session?.user?.username ?? null
    await api<Session>(IMPERSONATION_PATH, { method: 'DELETE' })
    endSession()
    clearCachedConnection(prevUser)
    window.location.assign(withBase('/'))
  }, [session?.user?.username])

  const canGlobal = useCallback(
    (cap: GlobalCapability) => Boolean(session?.abilities.global.includes(cap)),
    [session],
  )

  const canAnyOrg = useCallback(
    (cap: OrganizationCapability) => Boolean(session?.abilities.organization.includes(cap)),
    [session],
  )

  const value = useMemo(
    () => ({ loading, loadError, session, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg }),
    [loading, loadError, session, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg],
  )

  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}
