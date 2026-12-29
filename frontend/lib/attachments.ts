import { msg } from '../i18n/messages.ts'
import { groupAvatarPath } from '#shared/access.ts'
import {
  ATTACHMENT_FILENAME_HEADER,
  ATTACHMENTS_PATH,
  AVATAR_ATTACHMENT_PATH,
  attachmentIdFromPath,
  attachmentMetaPath,
  attachmentUrl,
  type AttachmentKind,
  type AttachmentMetadata,
  type UploadAvatarResponse,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { docAttachmentsPath } from '#shared/documents.ts'
import { api, ApiError, errorAnswer } from '../api.ts'
import { withBase, withoutBase } from './base.ts'
import { appendQueryParam } from './utils.ts'

interface UploadAttachmentOptions {
  kind?: Exclude<AttachmentKind, 'avatar'>
  documentId: string
  shareRef?: string
  signal?: AbortSignal
  onProgress?: (ratio: number) => void
}

function uploadBinary<T>(
  path: string,
  file: File,
  {
    signal,
    onProgress,
  }: {
    signal?: AbortSignal
    onProgress?: (ratio: number) => void
  } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException(msg('The upload was aborted.'), 'AbortError'))
      return
    }

    const xhr = new XMLHttpRequest()
    xhr.open('POST', withBase(path))
    xhr.withCredentials = true
    // Parsed as JSON by the browser: null when the body isn't JSON.
    xhr.responseType = 'json'
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    if (file.name) {
      xhr.setRequestHeader(ATTACHMENT_FILENAME_HEADER, encodeURIComponent(file.name))
    }
    const onAbort = () => xhr.abort()
    const cleanup = () => signal?.removeEventListener('abort', onAbort)
    signal?.addEventListener('abort', onAbort, { once: true })

    xhr.upload.onprogress = event => {
      if (event.lengthComputable && event.total > 0) {
        onProgress?.(Math.min(1, Math.max(0, event.loaded / event.total)))
      }
    }

    xhr.onabort = () => {
      cleanup()
      reject(new DOMException(msg('The upload was aborted.'), 'AbortError'))
    }

    xhr.onerror = () => {
      cleanup()
      reject(new Error(msg('Upload network error')))
    }

    xhr.onload = () => {
      cleanup()
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new ApiError(xhr.status, errorAnswer(xhr.response)))
        return
      }
      if (xhr.response === null) reject(new Error(msg('Invalid upload response from server')))
      else resolve(xhr.response as T)
    }

    xhr.send(file)
  })
}

export function attachmentHref(url: string, shareRef?: string): string {
  const baseUrl = url.startsWith(`${ATTACHMENTS_PATH}/`) ? withBase(url) : url
  if (!shareRef || !url.startsWith(`${ATTACHMENTS_PATH}/`)) return baseUrl
  return appendQueryParam(baseUrl, 'shareRef', shareRef)
}

export function attachmentDownloadHref(url: string, shareRef?: string): string {
  return appendQueryParam(attachmentHref(url, shareRef), 'download', '1')
}

export function extractAttachmentIdFromHref(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  let normalized = trimmed.split(/[?#]/, 1)[0]
  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    try {
      normalized = new URL(normalized).pathname
    } catch {
      return null
    }
  }
  return attachmentIdFromPath(withoutBase(normalized))
}

export function uploadAttachment(file: File, options: UploadAttachmentOptions): Promise<UploadedAttachment> {
  const qs = new URLSearchParams()
  if (options.kind) qs.set('kind', options.kind)
  qs.set('documentId', options.documentId)
  if (options.shareRef) qs.set('shareRef', options.shareRef)
  const query = qs.toString()
  return uploadBinary<UploadedAttachment>(
    `${ATTACHMENTS_PATH}${query ? `?${query}` : ''}`,
    file,
    { signal: options.signal, onProgress: options.onProgress },
  )
}

export function uploadUserAvatar(
  file: File,
  options: { signal?: AbortSignal; onProgress?: (ratio: number) => void } = {},
): Promise<UploadAvatarResponse> {
  return uploadBinary<UploadAvatarResponse>(AVATAR_ATTACHMENT_PATH, file, options)
}

export function removeUserAvatar(): Promise<void> {
  return api<void>(AVATAR_ATTACHMENT_PATH, { method: 'DELETE' })
}

export function uploadGroupAvatar(
  groupId: string,
  file: File,
  options: { signal?: AbortSignal; onProgress?: (ratio: number) => void } = {},
): Promise<UploadAvatarResponse> {
  return uploadBinary<UploadAvatarResponse>(groupAvatarPath(groupId), file, options)
}

export function removeGroupAvatar(groupId: string): Promise<void> {
  return api<void>(groupAvatarPath(groupId), { method: 'DELETE' })
}

export async function listDocumentAttachments(
  documentId: string,
  options: { shareRef?: string; signal?: AbortSignal } = {},
): Promise<AttachmentMetadata[]> {
  const res = await api<{ attachments: AttachmentMetadata[] }>(docAttachmentsPath(documentId), options)
  return res.attachments
}

export async function deleteAttachment(id: string, options: { shareRef?: string } = {}): Promise<void> {
  await api<void>(attachmentUrl(id), { method: 'DELETE', shareRef: options.shareRef })
}

export function loadAttachmentMeta(
  id: string,
  options: { shareRef?: string } = {},
): Promise<AttachmentMetadata | null> {
  // The mounted node caches its own metadata. Never reuse it across documents or sessions.
  return api<AttachmentMetadata>(attachmentMetaPath(id), options).catch(() => null)
}
