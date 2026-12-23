export type NotificationKind = 'mention' | 'comment' | 'reply' | 'share' | 'suggestion' | 'version'

export interface NotificationView {
  id: string
  kind: NotificationKind
  actorName: string
  documentId: string | null
  documentTitle: string | null
  message: string
  readAt: string | null
  createdAt: string
}

export interface NotificationsResponse {
  unreadCount: number
  notifications: NotificationView[]
}

export const NOTIFICATIONS_PATH = '/api/notifications'

export type AttachmentKind = 'image' | 'video' | 'file' | 'avatar'

export const ATTACHMENT_MAX_BYTES = 25 * 1024 * 1024
export const ATTACHMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024
export const ATTACHMENT_MAX_FILES = 10
export const ATTACHMENT_IMAGE_ACCEPT = 'image/png,image/jpeg,image/webp,image/gif,image/avif'
export const ATTACHMENT_VIDEO_ACCEPT = 'video/mp4,video/webm'

export interface UploadedAttachment {
  id: string
  kind: AttachmentKind
  filename: string
  mimeType: string
  sizeBytes: number
  url: string
}

export const ATTACHMENTS_PATH = '/api/attachments'
export const attachmentUrl = (id: string) => `${ATTACHMENTS_PATH}/${encodeURIComponent(id)}`
