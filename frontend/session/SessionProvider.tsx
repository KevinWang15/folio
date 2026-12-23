import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  IMPERSONATION_PATH,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  type Session,
} from '#shared/session.ts'
import type { GlobalCapability, OrganizationCapability } from '#shared/capabilities.ts'
import { api, endSession, onUnauthorized } from '../api.ts'
import { clearCachedConnection } from '../assistant/keyStore.ts'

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

  const refresh = useCallback(async () => {
    setLoadError(null)
    try {
      const data = await api<Session>(SESSION_PATH)
      setSession(data)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') return
      setLoadError(err instanceof Error ? err.message : 'Unable to reach Folio server.')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void refresh() })
    return () => { active = false }
  }, [refresh])

  useEffect(() => {
    return onUnauthorized(() => {
      endSession()
      void refresh()
    })
  }, [refresh])

  const signInPassword = useCallback(async (username: string, password: string) => {
    const next = await api<Session>(PASSWORD_SESSION_PATH, { method: 'POST', body: { username, password } })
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
    window.location.assign('/login')
  }, [session?.user?.username])

  const impersonate = useCallback(async (userId: string) => {
    const prevUser = session?.user?.username ?? null
    await api<Session>(IMPERSONATION_PATH, { method: 'PUT', body: { userId } })
    endSession()
    clearCachedConnection(prevUser)
    window.location.assign('/')
  }, [session?.user?.username])

  const stopImpersonating = useCallback(async () => {
    const prevUser = session?.user?.username ?? null
    await api<Session>(IMPERSONATION_PATH, { method: 'DELETE' })
    endSession()
    clearCachedConnection(prevUser)
    window.location.assign('/')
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
