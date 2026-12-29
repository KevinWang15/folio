import { msg } from '../i18n/messages.ts'
import { useSessionPreferences } from '../lib/preferences.ts'
import { clearBootSession, peekBootSession, pendingBootSession, type BootSession } from './bootSession.ts'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import {
  IMPERSONATION_PATH,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  type Session,
} from '#shared/session.ts'
import type { GlobalCapability, OrganizationCapability } from '#shared/capabilities.ts'
import { api, endSession, isAbortError, onUnauthorized } from '../api.ts'
import { clearCachedConnection } from '../assistant/keyStore.ts'
import { withBase } from '../lib/base.ts'
import { unsubscribeCurrentBrowserPush } from '../notifications/desktopPush.ts'

interface SessionContextValue extends Omit<ReturnType<typeof useSessionPreferences>, 'waiting'> {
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
  // The session main.tsx fetched before the first render, if it arrived in time.
  const [boot] = useState(peekBootSession)
  // Settings that came with a late boot lookup; the preferences hook uses them instead of asking again.
  const [prefetchedSettings, setPrefetchedSettings] = useState<BootSession | null>(boot)
  useEffect(() => () => clearBootSession(), [])
  const [loading, setLoading] = useState(!boot)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [session, setSession] = useState<Session | null>(boot?.session ?? null)
  const { waiting, settings, updateSettings, resolvedTheme } = useSessionPreferences(session, prefetchedSettings)
  const refreshSeqRef = useRef(0)
  const previousUser = useRef<Session['user'] | undefined>(boot ? boot.session.user ?? null : undefined)

  const acceptSession = useCallback((next: Session | null) => {
    const prev = previousUser.current
    const user = next?.user ?? null
    // The initial session lookup runs alongside public route requests.
    // Only a change of identity invalidates outstanding work.
    if (prev !== undefined && prev?.id !== user?.id) endSession()
    if (prev && prev.username !== user?.username) clearCachedConnection(prev.username)
    previousUser.current = user
    setSession(next)
    setLoadError(null)
    setLoading(!next)
  }, [])

  const refresh = useCallback(async () => {
    const seq = ++refreshSeqRef.current
    setLoadError(null)
    try {
      const data = await api<Session>(SESSION_PATH)
      if (refreshSeqRef.current !== seq) return
      acceptSession(data)
    } catch (err) {
      if (refreshSeqRef.current !== seq) return
      if (isAbortError(err)) return
      setLoadError(err instanceof Error ? err.message : msg('Unable to reach Folio server.'))
      setLoading(false)
    }
  }, [acceptSession])

  useEffect(() => {
    if (boot) return
    let active = true
    // A lookup main.tsx started may still be on its way; use it rather than asking again.
    const inFlight = pendingBootSession()
    void (inFlight ?? Promise.resolve(null)).then(arrived => {
      if (!active) return
      if (arrived) {
        setPrefetchedSettings(arrived)
        acceptSession(arrived.session)
      } else void refresh()
    })
    return () => { active = false }
  }, [refresh, boot, acceptSession])

  useEffect(() => {
    return onUnauthorized(() => {
      acceptSession(null)
      void refresh()
    })
  }, [refresh, acceptSession])

  const signInPassword = useCallback(async (username: string, password: string) => {
    const next = await api<Session>(PASSWORD_SESSION_PATH, { method: 'POST', body: { username, password } })
    ++refreshSeqRef.current
    acceptSession(next)
    return next
  }, [acceptSession])

  // Reload after an explicit sign-out or impersonation change to close editor
  // connections and discard the previous account's workspace and assistant state.
  const signOut = useCallback(async () => {
    const prevUser = session?.user?.username ?? null
    await unsubscribeCurrentBrowserPush()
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
    () => ({ loading: loading || waiting, loadError, session, settings, updateSettings, resolvedTheme, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg }),
    [loading, waiting, loadError, session, settings, updateSettings, resolvedTheme, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg],
  )

  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}
