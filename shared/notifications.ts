/**
 * In-app notifications inbox contract:
 *
 *   GET    /api/notifications                the user's visible notifications + live unread count (`?unread=1`, `?limit=...`)
 *   PUT    /api/notifications/:id/read       marks one notification as read (204)
 *   POST   /api/notifications/:id/read       legacy alias for marking one notification as read (204)
 *   DELETE /api/notifications/:id/read       marks one notification as unread (204)
 *   POST   /api/notifications/read-all       marks every notification as read (204)
 *   DELETE /api/notifications/:id            deletes one notification belonging to the user (204)
 *   POST   /api/notifications/delete         deletes a batch of notifications belonging to the user (204)
 */
export type NotificationKind = 'mention' | 'comment' | 'reply' | 'share' | 'suggestion' | 'version'

export type NotificationCategory = 'all' | 'mentions' | 'comments' | 'shares'

export const MENTION_NOTIFICATION_KINDS: readonly NotificationKind[] = ['mention']
export const COMMENT_NOTIFICATION_KINDS: readonly NotificationKind[] = ['comment', 'reply', 'suggestion']
export const SHARE_NOTIFICATION_KINDS: readonly NotificationKind[] = ['share', 'version']

export const NOTIFICATION_LIMIT_DEFAULT = 50
export const NOTIFICATION_LIMIT_MAX = 100
export const NOTIFICATION_SNIPPET_MAX = 180

export interface NotificationView {
  id: string
  kind: NotificationKind
  actorName: string
  documentId: string | null
  documentTitle: string | null
  threadId: string | null
  message: string
  snippet: string | null
  roleName?: string
  /** Ready-to-navigate client route (with `?comment=<threadId>` deep link when applicable). */
  href: string
  read: boolean
  readAt: string | null
  createdAt: string
}

export interface NotificationsResponse {
  unreadCount: number
  notifications: NotificationView[]
}

export interface DeleteNotificationsBody {
  ids: string[]
}

export const NOTIFICATIONS_PATH = '/api/notifications'
export const NOTIFICATIONS_READ_ALL_PATH = `${NOTIFICATIONS_PATH}/read-all`
export const NOTIFICATIONS_DELETE_PATH = `${NOTIFICATIONS_PATH}/delete`
export const notificationPath = (id: string) => `${NOTIFICATIONS_PATH}/${encodeURIComponent(id)}`
export const notificationReadPath = (id: string) => `${NOTIFICATIONS_PATH}/${encodeURIComponent(id)}/read`
