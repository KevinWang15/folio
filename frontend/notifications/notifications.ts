import { createContext, useContext } from 'react'
import type { NotificationView } from '#shared/notifications.ts'

export interface NotificationsContextValue {
  status: 'guest' | 'loading' | 'unavailable' | 'loaded' | 'failed'
  error?: Error
  notifications: NotificationView[]
  unreadCount: number
  canRead: boolean
  canWrite: boolean
  refresh: () => void
  markRead: (id: string, read: boolean) => Promise<void>
  markAllRead: () => Promise<void>
  remove: (id: string) => Promise<void>
  removeMany: (ids: readonly string[]) => Promise<void>
}

export const NotificationsContext = createContext<NotificationsContextValue | null>(null)

export function useNotifications(): NotificationsContextValue {
  const ctx = useContext(NotificationsContext)
  if (!ctx) throw new Error('useNotifications must be used inside NotificationsProvider')
  return ctx
}
