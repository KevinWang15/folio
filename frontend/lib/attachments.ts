import { groupAvatarPath } from '#shared/access.ts'
import {
  ATTACHMENT_FILENAME_HEADER,
  ATTACHMENTS_PATH,
  AVATAR_ATTACHMENT_PATH,
  attachmentDownloadPath,
  attachmentIdFromPath,
  attachmentMetaPath,
  attachmentUrl,
  type AttachmentKind,
  type AttachmentMetadata,
  type UploadAvatarResponse,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { docAttachmentsPath } from '#shared/documents.ts'
import type { ErrorAnswer } from '#shared/errors.ts'
import { api, ApiError } from '../api.ts'
import { withBase } from './base.ts'

export interface UploadAttachmentOptions {
  kind?: AttachmentKind
  documentId?: string
  shareToken?: string
  sharePassword?: string
  signal?: AbortSignal
  onProgress?: (ratio: number) => void
}

function parseErrorBody(raw: string): Partial<ErrorAnswer> {
  try {
    const parsed: unknown = JSON.parse(raw)
    if (typeof parsed === 'object' && parsed !== null) {
      return parsed as Partial<ErrorAnswer>
    }
  } catch {
    // Non-JSON response
  }
  return {}
}

function uploadBinary<T>(
  path: string,
  file: File,
  {
    headers,
    signal,
    onProgress,
  }: {
    headers?: Record<string, string>
    signal?: AbortSignal
    onProgress?: (ratio: number) => void
  } = {},
): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) {
      reject(new DOMException('The upload was aborted.', 'AbortError'))
      return
    }

    const xhr = new XMLHttpRequest()
    xhr.open('POST', withBase(path))
    xhr.withCredentials = true
    xhr.setRequestHeader('Content-Type', file.type || 'application/octet-stream')
    if (file.name) {
      xhr.setRequestHeader(ATTACHMENT_FILENAME_HEADER, encodeURIComponent(file.name))
    }
    if (headers) {
      for (const [k, v] of Object.entries(headers)) {
        xhr.setRequestHeader(k, v)
      }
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
      reject(new DOMException('The upload was aborted.', 'AbortError'))
    }

    xhr.onerror = () => {
      cleanup()
      reject(new Error('Upload network error'))
    }

    xhr.onload = () => {
      cleanup()
      if (xhr.status < 200 || xhr.status >= 300) {
        const parsed = parseErrorBody(xhr.responseText)
        reject(new ApiError(xhr.status, { ...parsed, error: parsed.error ?? `Upload failed (HTTP ${xhr.status})` }))
        return
      }
      try {
        resolve(JSON.parse(xhr.responseText) as T)
      } catch {
        reject(new Error('Invalid upload response from server'))
      }
    }

    xhr.send(file)
  })
}

function appendQueryParam(url: string, key: string, value: string): string {
  const hashIndex = url.indexOf('#')
  const base = hashIndex >= 0 ? url.slice(0, hashIndex) : url
  const hash = hashIndex >= 0 ? url.slice(hashIndex) : ''
  const sep = base.includes('?') ? '&' : '?'
  return `${base}${sep}${encodeURIComponent(key)}=${encodeURIComponent(value)}${hash}`
}

const mediaRefs = new Map<string, string>()

export function registerShareMedia(token: string, id: string) {
  mediaRefs.set(token, id)
  return () => { mediaRefs.delete(token) }
}

export function appendShareToken(url: string, shareToken?: string): string {
  const baseUrl = url.startsWith('/api/attachments/') ? withBase(url) : url
  if (!shareToken || !url.startsWith('/api/attachments/')) return baseUrl
  const ref = mediaRefs.get(shareToken)
  return ref ? appendQueryParam(baseUrl, 'shareRef', ref) : baseUrl
}

export function attachmentDownloadHref(url: string, shareToken?: string): string {
  return appendQueryParam(appendShareToken(url, shareToken), 'download', '1')
}

export function extractAttachmentIdFromHref(href: string): string | null {
  const trimmed = href.trim()
  if (!trimmed) return null
  const withoutQuery = trimmed.split(/[?#]/, 1)[0]
  const basePrefix = withBase('/')
  let normalized = withoutQuery
  if (normalized.startsWith('http://') || normalized.startsWith('https://')) {
    try {
      normalized = new URL(normalized).pathname
    } catch {
      return null
    }
  }
  if (basePrefix !== '/' && normalized.startsWith(basePrefix)) {
    normalized = `/${normalized.slice(basePrefix.length)}`
  }
  return attachmentIdFromPath(normalized)
}

export function uploadAttachment(file: File, options: UploadAttachmentOptions = {}): Promise<UploadedAttachment> {
  const qs = new URLSearchParams()
  if (options.kind) qs.set('kind', options.kind)
  if (options.documentId) qs.set('documentId', options.documentId)
  if (options.shareToken) qs.set('shareToken', options.shareToken)
  const headers: Record<string, string> = {}
  if (options.sharePassword) headers['X-Share-Password'] = options.sharePassword
  const query = qs.toString()
  return uploadBinary<UploadedAttachment>(
    `${ATTACHMENTS_PATH}${query ? `?${query}` : ''}`,
    file,
    { headers, signal: options.signal, onProgress: options.onProgress },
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
  options: { shareToken?: string; sharePassword?: string; signal?: AbortSignal } = {},
): Promise<AttachmentMetadata[]> {
  const qs = new URLSearchParams()
  if (options.shareToken) qs.set('shareToken', options.shareToken)
  const headers: Record<string, string> = {}
  if (options.sharePassword) headers['X-Share-Password'] = options.sharePassword
  const res = await api<{ attachments: AttachmentMetadata[] }>(
    `${docAttachmentsPath(documentId)}${qs.toString() ? `?${qs.toString()}` : ''}`,
    { headers, signal: options.signal },
  )
  for (const meta of res.attachments) {
    attachmentMetaCache.set(meta.id, meta)
  }
  return res.attachments
}

export async function deleteAttachment(
  id: string,
  options: { shareToken?: string; sharePassword?: string } = {},
): Promise<void> {
  const qs = new URLSearchParams()
  if (options.shareToken) qs.set('shareToken', options.shareToken)
  const headers: Record<string, string> = {}
  if (options.sharePassword) headers['X-Share-Password'] = options.sharePassword
  await api<void>(`${attachmentUrl(id)}${qs.toString() ? `?${qs.toString()}` : ''}`, {
    method: 'DELETE',
    headers,
  })
  attachmentMetaCache.delete(id)
}

const attachmentMetaCache = new Map<string, AttachmentMetadata>()
const attachmentMetaInflight = new Map<string, Promise<AttachmentMetadata | null>>()

export function getCachedAttachmentMeta(id: string): AttachmentMetadata | undefined {
  return attachmentMetaCache.get(id)
}

export function primeAttachmentMeta(uploaded: UploadedAttachment, documentId: string | null = null): void {
  attachmentMetaCache.set(uploaded.id, {
    ...uploaded,
    documentId,
    createdAt: new Date().toISOString(),
    downloadUrl: attachmentDownloadPath(uploaded.id),
  })
}

export function loadAttachmentMeta(
  id: string,
  options: { shareToken?: string; sharePassword?: string } = {},
): Promise<AttachmentMetadata | null> {
  const cached = attachmentMetaCache.get(id)
  if (cached) return Promise.resolve(cached)
  const key = `${id}:${options.shareToken ?? ''}`
  const existing = attachmentMetaInflight.get(key)
  if (existing) return existing

  const qs = new URLSearchParams()
  if (options.shareToken) qs.set('shareToken', options.shareToken)
  const headers: Record<string, string> = {}
  if (options.sharePassword) headers['X-Share-Password'] = options.sharePassword

  const promise = api<AttachmentMetadata>(
    `${attachmentMetaPath(id)}${qs.toString() ? `?${qs.toString()}` : ''}`,
    { headers },
  )
    .then(meta => {
      attachmentMetaCache.set(id, meta)
      return meta
    })
    .catch(() => null)
    .finally(() => {
      attachmentMetaInflight.delete(key)
    })
  attachmentMetaInflight.set(key, promise)
  return promise
}
