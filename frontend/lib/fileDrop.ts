import { msg } from '../i18n/messages.ts'
import {
  ATTACHMENT_FILE_MAX_BYTES,
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_IMAGE_MIME_TYPES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENT_MAX_FILES,
} from '#shared/attachments.ts'
import { DOCUMENT_MAX_BYTES } from '#shared/documents.ts'
import { formatBytes } from './formatBytes.ts'

export type FileDropKind = 'import' | 'insert' | 'attachment' | 'cover'

export function isRaster(file: File) {
  return ATTACHMENT_IMAGE_MIME_TYPES.some(type => type === file.type)
}

// Validate the whole batch before offering to upload any part of it.
export function dropError(files: readonly File[], kind: FileDropKind): string | undefined {
  if (!files.length) return msg('Drop individual files here. Folders are not supported.')
  const single = kind === 'cover' || kind === 'attachment'
  if (single && files.length > 1) return msg('Drop one file at a time here.')
  if (files.length > ATTACHMENT_MAX_FILES) return msg('Drop up to {ATTACHMENT_MAX_FILES} files at once.', { ATTACHMENT_MAX_FILES })
  for (const file of files) {
    if (!file.size) return msg('“{name}” is empty. Choose a file with content.', { name: file.name })
    if (kind === 'import' && !/\.(md|markdown|txt)$/i.test(file.name)) {
      return msg('Drop Markdown or text files here to create pages. For other files, drop them into an open document.')
    }
    if (kind === 'cover' && !isRaster(file)) return msg('Choose a PNG, JPEG, WebP, GIF, or AVIF cover image.')
    const limit = kind === 'import' ? DOCUMENT_MAX_BYTES
      : isRaster(file) ? ATTACHMENT_IMAGE_MAX_BYTES
      : kind === 'insert' ? ATTACHMENT_FILE_MAX_BYTES
      : ATTACHMENT_MAX_BYTES
    if (file.size > limit) {
      const message = msg('“{name}” exceeds the {limit} limit.', { name: file.name, limit: formatBytes(limit) })
      return kind === 'insert' && !isRaster(file) && file.size <= ATTACHMENT_MAX_BYTES
        ? message + ' ' + msg('Use the Attachments panel for larger files.') : message
    }
  }
}

export async function readPageFile(file: File) {
  const markdown = await file.text()
  if (markdown.includes('\0')) throw new Error(msg('“{name}” does not look like a text file.', { name: file.name }))
  if (markdown.length > 2_000_000) throw new Error(msg('“{name}” exceeds the 2 million character limit.', { name: file.name }))
  const title = file.name.replace(/\.(md|markdown|txt)$/i, '').trim().slice(0, 240) || 'Imported Document'
  return { title, markdown }
}
