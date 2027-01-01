import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useNavigate } from 'react-router'
import {
  NOTIFICATIONS_DELETE_PATH,
  NOTIFICATIONS_PATH,
  NOTIFICATIONS_READ_ALL_PATH,
  notificationPath,
  notificationReadPath,
  type DeleteNotificationsBody,
  type NotificationsResponse,
  type NotificationView,
} from '#shared/notifications.ts'
import { api, errorMessage, isAbortError } from '../api.ts'
import { desktopApp } from '../desktopApp.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { NotificationsContext, type NotificationsContextValue } from './notifications.ts'

const POLL_INTERVAL_MS = 45_000
const FOCUS_COOLDOWN_MS = 1_500

interface InboxState {
  status: 'idle' | 'loading' | 'loaded' | 'failed'
  notifications: NotificationView[]
  unreadCount: number
  error?: Error
}

const EMPTY: InboxState = { status: 'idle', notifications: [], unreadCount: 0 }

/**
 * Keeps the signed-in user's notification inbox in sync across the top-bar bell popover and
 * `/notifications` page, refreshing on focus, visibility-aware polling, and instant Service Worker
 * push wake-up messages. Reading or deleting tells the desktop app (desktopApp.ts), whose unread dot follows.
 */
export function NotificationsProvider({ children }: { children: ReactNode }) {
  const navigate = useNavigate()
  const { loading: sessionLoading, session, canGlobal } = useSession()
  const userId = session?.user?.id ?? null
  const canRead = Boolean(userId) && canGlobal('notification.read')
  const canWrite = Boolean(userId) && canGlobal('notification.write')

  const [state, setState] = useState<InboxState>(EMPTY)
  const stateRef = useRef(state)
  useLayoutEffect(() => { stateRef.current = state })
  const generation = useRef(0)
  const controllerRef = useRef<AbortController | null>(null)
  const lastLoadAt = useRef(0)

  const load = useCallback(async (background: boolean) => {
    if (!canRead) return
    lastLoadAt.current = Date.now()
    controllerRef.current?.abort()
    const controller = new AbortController()
    controllerRef.current = controller
    const currentGen = ++generation.current
    if (!background) {
      setState(prev => (prev.status === 'loaded' ? prev : { ...prev, status: 'loading', error: undefined }))
    }
    try {
      const data = await api<NotificationsResponse>(NOTIFICATIONS_PATH, { signal: controller.signal })
      if (generation.current !== currentGen) return
      setState({
        status: 'loaded',
        notifications: data.notifications,
        unreadCount: data.unreadCount,
      })
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error) || generation.current !== currentGen) return
      if (!background) {
        setState(prev => ({
          ...prev,
          status: 'failed',
          error: error instanceof Error ? error : new Error(String(error)),
        }))
      }
    }
  }, [canRead])

  // Initial load + visibility-aware polling + focus revalidation (wipe on user change).
  useEffect(() => {
    generation.current++
    controllerRef.current?.abort()
    let active = true
    if (!canRead) {
      queueMicrotask(() => { if (active) setState(EMPTY) })
      return () => { active = false }
    }

    queueMicrotask(() => { if (active) void load(false) })

    const onReturn = () => {
      if (document.visibilityState === 'visible' && Date.now() - lastLoadAt.current >= FOCUS_COOLDOWN_MS) {
        void load(true)
      }
    }
    const poll = window.setInterval(() => {
      if (document.visibilityState === 'visible') void load(true)
    }, POLL_INTERVAL_MS)

    window.addEventListener('focus', onReturn)
    document.addEventListener('visibilitychange', onReturn)
    return () => {
      active = false
      window.clearInterval(poll)
      window.removeEventListener('focus', onReturn)
      document.removeEventListener('visibilitychange', onReturn)
      controllerRef.current?.abort()
    }
  }, [canRead, userId, load])

  // Refresh the bell immediately when `/sw.js` receives a wake-up push, and handle SPA deep-link clicks.
  useEffect(() => {
    if (!canRead || !('serviceWorker' in navigator)) return
    const onMessage = (event: MessageEvent) => {
      const data = event.data as { type?: unknown; href?: unknown } | null
      if (!data || typeof data !== 'object') return
      if (data.type === 'FOLIO_PUSH_RECEIVED') {
        void load(true)
      } else if (data.type === 'FOLIO_NOTIFICATION_CLICK' && typeof data.href === 'string' && data.href.startsWith('/')) {
        void navigate(data.href)
      }
    }
    navigator.serviceWorker.addEventListener('message', onMessage)
    return () => navigator.serviceWorker.removeEventListener('message', onMessage)
  }, [canRead, load, navigate])

  const refresh = useCallback(() => {
    void load(false)
  }, [load])

  const markRead = useCallback(async (id: string, nextRead: boolean) => {
    if (!canWrite) return
    const target = stateRef.current.notifications.find(item => item.id === id)
    if (!target || target.read === nextRead) return
    const prevRead = target.read
    const prevReadAt = target.readAt
    setState(prev => {
      const item = prev.notifications.find(n => n.id === id)
      if (!item || item.read === nextRead) return prev
      return {
        ...prev,
        notifications: prev.notifications.map(n => (
          n.id === id ? { ...n, read: nextRead, readAt: nextRead ? new Date().toISOString() : null } : n
        )),
        unreadCount: Math.max(0, prev.unreadCount + (nextRead ? -1 : 1)),
      }
    })
    try {
      await api<void>(notificationReadPath(id), { method: nextRead ? 'PUT' : 'DELETE' })
      desktopApp?.notificationsChanged()
    } catch (error) {
      if (isAbortError(error)) return
      notify.error(errorMessage(error, msg('Could not update notification status.')))
      setState(prev => {
        const item = prev.notifications.find(n => n.id === id)
        if (!item || item.read === prevRead) return prev
        return {
          ...prev,
          notifications: prev.notifications.map(n => (
            n.id === id ? { ...n, read: prevRead, readAt: prevReadAt } : n
          )),
          unreadCount: Math.max(0, prev.unreadCount + (prevRead ? -1 : 1)),
        }
      })
    }
  }, [canWrite])

  const markAllRead = useCallback(async () => {
    if (!canWrite) return
    const unreadIds = new Set(stateRef.current.notifications.filter(item => !item.read).map(item => item.id))
    if (unreadIds.size === 0 && stateRef.current.unreadCount === 0) return
    const prevUnreadCount = stateRef.current.unreadCount
    const nowIso = new Date().toISOString()
    setState(prev => {
      if (prev.unreadCount === 0) return prev
      return {
        ...prev,
        notifications: prev.notifications.map(item => (item.read ? item : { ...item, read: true, readAt: nowIso })),
        unreadCount: 0,
      }
    })
    try {
      await api<void>(NOTIFICATIONS_READ_ALL_PATH, { method: 'POST' })
      desktopApp?.notificationsChanged()
    } catch (error) {
      if (isAbortError(error)) return
      notify.error(errorMessage(error, msg('Could not mark notifications as read.')))
      setState(prev => ({
        ...prev,
        notifications: prev.notifications.map(item => (unreadIds.has(item.id) ? { ...item, read: false, readAt: null } : item)),
        unreadCount: Math.max(prev.unreadCount, prevUnreadCount),
      }))
    }
  }, [canWrite])

  const remove = useCallback(async (id: string) => {
    if (!canWrite) return
    const snapshot = stateRef.current
    if (!snapshot.notifications.some(item => item.id === id)) return
    generation.current++
    controllerRef.current?.abort()
    setState(prev => {
      const removed = prev.notifications.find(item => item.id === id)
      if (!removed) return prev
      return {
        ...prev,
        notifications: prev.notifications.filter(item => item.id !== id),
        unreadCount: Math.max(0, prev.unreadCount - (removed.read ? 0 : 1)),
      }
    })
    try {
      await api<void>(notificationPath(id), { method: 'DELETE' })
      desktopApp?.notificationsChanged()
    } catch (error) {
      if (isAbortError(error)) return
      notify.error(errorMessage(error, msg('Could not delete notification.')))
      setState(snapshot)
      void load(true)
    }
  }, [canWrite, load])

  const removeMany = useCallback(async (ids: readonly string[]) => {
    if (!canWrite) return
    const unique = [...new Set(ids)]
    if (unique.length === 0) return
    const idSet = new Set(unique)
    const snapshot = stateRef.current
    const removedUnread = snapshot.notifications.reduce(
      (sum, item) => sum + (idSet.has(item.id) && !item.read ? 1 : 0),
      0,
    )
    generation.current++
    controllerRef.current?.abort()
    setState(prev => ({
      ...prev,
      notifications: prev.notifications.filter(item => !idSet.has(item.id)),
      unreadCount: Math.max(0, prev.unreadCount - removedUnread),
    }))
    try {
      await api<void>(NOTIFICATIONS_DELETE_PATH, {
        method: 'POST',
        body: { ids: unique } satisfies DeleteNotificationsBody,
      })
      desktopApp?.notificationsChanged()
      notify.success(msg('Deleted {count, plural, one {# notification} other {# notifications}}', { count: unique.length }))
    } catch (error) {
      if (isAbortError(error)) return
      notify.error(errorMessage(error, msg('Could not delete notifications.')))
      setState(snapshot)
      void load(true)
    }
  }, [canWrite, load])

  const value = useMemo<NotificationsContextValue>(() => {
    if (sessionLoading) {
      return { status: 'loading', notifications: [], unreadCount: 0, canRead: false, canWrite: false, refresh, markRead, markAllRead, remove, removeMany }
    }
    if (!userId) {
      return { status: 'guest', notifications: [], unreadCount: 0, canRead: false, canWrite: false, refresh, markRead, markAllRead, remove, removeMany }
    }
    if (!canRead) {
      return { status: 'unavailable', notifications: [], unreadCount: 0, canRead: false, canWrite: false, refresh, markRead, markAllRead, remove, removeMany }
    }
    return {
      status: state.status === 'idle' ? 'loading' : state.status,
      ...(state.error !== undefined && { error: state.error }),
      notifications: state.notifications,
      unreadCount: state.unreadCount,
      canRead,
      canWrite,
      refresh,
      markRead,
      markAllRead,
      remove,
      removeMany,
    }
  }, [sessionLoading, userId, canRead, canWrite, state, refresh, markRead, markAllRead, remove, removeMany])

  return <NotificationsContext value={value}>{children}</NotificationsContext>
}
