/**
 * Shared contract for uploaded images, videos, file attachments, interactive HTML documents,
 * and user/group avatars.
 *
 *   POST   /api/attachments              streams raw bytes (`X-Attachment-Filename`, required `?documentId=...`, optional `&kind=image|video|file`) → 201 UploadedAttachment
 *   GET    /api/attachments/:id          streams inline with accurate MIME type and per-MIME CSP (`?download=1` forces download; extra query params pass through for HTML documents)
 *   GET    /api/attachments/:id/meta     returns attachment metadata (filename, kind, mimeType, sizeBytes, createdAt, url, downloadUrl)
 *   DELETE /api/attachments/:id          removes a document attachment
 *   POST   /api/attachments/avatar       uploads & normalizes the signed-in user's 512×512 WebP avatar → 201 UploadAvatarResponse
 *   DELETE /api/attachments/avatar       removes the signed-in user's avatar → 204
 *   POST   /api/access/groups/:id/avatar uploads & normalizes a group's 512×512 WebP avatar → 201 UploadAvatarResponse
 *   DELETE /api/access/groups/:id/avatar removes a group's avatar → 204
 */
import { UUID_RE } from './ids.ts'

export const ATTACHMENTS_PATH = '/api/attachments'
export const AVATAR_ATTACHMENT_PATH = `${ATTACHMENTS_PATH}/avatar`

/** Canonical relative path of a Folio attachment (`/api/attachments/<uuid>`). */
export const ATTACHMENT_URL_PATH = new RegExp(`^/api/attachments/(${UUID_RE.source.slice(1, -1)})$`, 'i')

export const attachmentUrl = (id: string) => `${ATTACHMENTS_PATH}/${encodeURIComponent(id)}`
export const attachmentMetaPath = (id: string) => `${ATTACHMENTS_PATH}/${encodeURIComponent(id)}/meta`
export const attachmentDownloadPath = (id: string) => `${ATTACHMENTS_PATH}/${encodeURIComponent(id)}?download=1`
export const isAttachmentPath = (path: string) => ATTACHMENT_URL_PATH.test(path)
export const attachmentIdFromPath = (path: string): string | null => ATTACHMENT_URL_PATH.exec(path)?.[1] ?? null

/** Verified raster image MIME types safe to render inline (`<img>`). SVG is intentionally excluded. */
export const ATTACHMENT_IMAGE_MIME_TYPES = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/avif',
] as const

export type AttachmentImageMimeType = (typeof ATTACHMENT_IMAGE_MIME_TYPES)[number]

export const ATTACHMENT_IMAGE_ACCEPT = ATTACHMENT_IMAGE_MIME_TYPES.join(',')

/** Browser-playable video MIME types rendered with an inline HTML5 player in documents. */
export const ATTACHMENT_VIDEO_MIME_TYPES = [
  'video/mp4',
  'video/webm',
  'video/ogg',
  'video/quicktime',
] as const

export type AttachmentVideoMimeType = (typeof ATTACHMENT_VIDEO_MIME_TYPES)[number]

export const ATTACHMENT_VIDEO_EXTENSIONS = ['mp4', 'm4v', 'webm', 'ogv', 'mov'] as const

export const ATTACHMENT_VIDEO_ACCEPT = [
  ...ATTACHMENT_VIDEO_MIME_TYPES,
  ...ATTACHMENT_VIDEO_EXTENSIONS.map(ext => `.${ext}`),
].join(',')

const GENERIC_VIDEO_FALLBACK_MIMES = new Set([
  '',
  'application/octet-stream',
  'application/x-unknown',
  'binary/octet-stream',
])

/** True when an attachment is a browser-playable video (by MIME type, or extension when MIME is generic/unknown). */
export function isPlayableVideoAttachment(mimeType: string | undefined, filename: string | undefined): boolean {
  const mime = (mimeType ?? '').split(';', 1)[0].trim().toLowerCase()
  if ((ATTACHMENT_VIDEO_MIME_TYPES as readonly string[]).includes(mime)) return true
  if (!GENERIC_VIDEO_FALLBACK_MIMES.has(mime)) return false
  const match = /\.([a-z0-9]{1,12})$/i.exec((filename ?? '').trim())
  return match ? (ATTACHMENT_VIDEO_EXTENSIONS as readonly string[]).includes(match[1].toLowerCase()) : false
}

/** Maximum raster image size enforced by both frontend and backend (10 MB). */
export const ATTACHMENT_IMAGE_MAX_BYTES = 10 * 1024 * 1024
/** Soft frontend limit for inline editor drag-drop / paste attachments (50 MB). */
export const ATTACHMENT_FILE_MAX_BYTES = 50 * 1024 * 1024
/** Hard backend streaming cap for standalone & large file uploads (500 MB). */
export const ATTACHMENT_MAX_BYTES = 500 * 1024 * 1024
export const AVATAR_DIMENSION = 512
export const AVATAR_UPLOAD_MAX_BYTES = 5 * 1024 * 1024
export const ATTACHMENT_MAX_FILES = 10
export const ATTACHMENT_FILENAME_MAX = 255
export const ATTACHMENT_FILENAME_HEADER = 'x-attachment-filename'

export type AttachmentKind = 'image' | 'video' | 'file' | 'avatar'

export interface UploadedAttachment {
  id: string
  kind: AttachmentKind
  filename: string
  mimeType: string
  sizeBytes: number
  url: string
}

export interface AttachmentMetadata extends UploadedAttachment {
  documentId: string | null
  createdAt: string
  downloadUrl: string
}

export interface UploadAvatarResponse {
  avatar: string
}

/** Formats a byte count into a concise human-readable file size (e.g. `24.8 MB`). */
export function formatAttachmentSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) return '0 B'
  if (bytes < 1024) return `${Math.round(bytes)} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(bytes < 10 * 1024 ? 1 : 0)} KB`
  if (bytes < 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(bytes < 100 * 1024 * 1024 ? 1 : 0)} MB`
  return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`
}
