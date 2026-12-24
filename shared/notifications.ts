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

export {
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PATH,
  attachmentUrl,
  type AttachmentKind,
  type AttachmentMetadata,
  type UploadedAttachment,
} from './attachments.ts'
