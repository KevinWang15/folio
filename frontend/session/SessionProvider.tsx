import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import {
  IMPERSONATION_PATH,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  type Session,
} from '#shared/session.ts'
import type { GlobalCapability, OrganizationCapability } from '#shared/capabilities.ts'
import { api } from '../api.ts'

interface SessionContextValue {
  loading: boolean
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
  const [session, setSession] = useState<Session | null>(null)

  const refresh = useCallback(async () => {
    try {
      const data = await api<Session>(SESSION_PATH)
      setSession(data)
    } catch {
      setSession(null)
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void refresh() })
    return () => { active = false }
  }, [refresh])

  const signInPassword = useCallback(async (username: string, password: string) => {
    const next = await api<Session>(PASSWORD_SESSION_PATH, { method: 'POST', body: { username, password } })
    setSession(next)
    return next
  }, [])

  const signOut = useCallback(async () => {
    const next = await api<Session>(SESSION_PATH, { method: 'DELETE' })
    setSession(next)
  }, [])

  const impersonate = useCallback(async (userId: string) => {
    const next = await api<Session>(IMPERSONATION_PATH, { method: 'PUT', body: { userId } })
    setSession(next)
  }, [])

  const stopImpersonating = useCallback(async () => {
    const next = await api<Session>(IMPERSONATION_PATH, { method: 'DELETE' })
    setSession(next)
  }, [])

  const canGlobal = useCallback(
    (cap: GlobalCapability) => Boolean(session?.abilities.global.includes(cap)),
    [session],
  )

  const canAnyOrg = useCallback(
    (cap: OrganizationCapability) => Boolean(session?.abilities.organization.includes(cap)),
    [session],
  )

  const value = useMemo(
    () => ({ loading, session, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg }),
    [loading, session, refresh, signInPassword, signOut, impersonate, stopImpersonating, canGlobal, canAnyOrg],
  )

  return <SessionContext value={value}>{children}</SessionContext>
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext)
  if (!ctx) throw new Error('useSession must be used inside SessionProvider')
  return ctx
}
