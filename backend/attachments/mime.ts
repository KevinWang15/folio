/**
 * Canonical MIME resolution, RFC 5987 Content-Disposition formatting, and per-MIME
 * Content-Security-Policy headers for uploaded attachments.
 *
 * Files are served with their accurate MIME type and `Content-Disposition: inline` by default
 * (unless `?download=1` is requested), so interactive HTML reports, PDFs, plain text/Markdown,
 * JSON, SVG, images, and media open directly in a browser tab, while non-renderable types
 * (archives, Office documents, binaries) prompt the browser's native download with their original
 * filename.
 *
 * Active web documents (`text/html`, `application/xhtml+xml`, `image/svg+xml`) are isolated into
 * a unique opaque origin via CSP `sandbox` (without `allow-same-origin`) so embedded scripts,
 * styles, charts, forms, popups, and client-side downloads work while staying unable to read
 * Folio session cookies or call authenticated same-origin APIs.
 */
import { ATTACHMENT_FILENAME_MAX } from '#shared/attachments.ts'

const MIME_TYPE_RE = /^[a-z0-9!#$&^_.+-]+\/[a-z0-9!#$&^_.+-]+$/i
const MIME_TYPE_MAX_LEN = 200
const EXTENSION_RE = /\.([a-z0-9]{1,16})$/i
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/g

const GENERIC_MIME_TYPES = new Set([
  '',
  'application/octet-stream',
  'application/x-unknown',
  'binary/octet-stream',
])

const EXTENSION_MIME_TYPES: Record<string, string> = {
  // Web & markup
  html: 'text/html',
  htm: 'text/html',
  xhtml: 'application/xhtml+xml',
  svg: 'image/svg+xml',
  xml: 'application/xml',
  css: 'text/css',
  js: 'text/javascript',
  mjs: 'text/javascript',
  cjs: 'text/javascript',

  // Documents, notes & structured data
  pdf: 'application/pdf',
  txt: 'text/plain',
  text: 'text/plain',
  log: 'text/plain',
  md: 'text/markdown',
  markdown: 'text/markdown',
  csv: 'text/csv',
  tsv: 'text/tab-separated-values',
  json: 'application/json',
  jsonl: 'application/x-ndjson',
  jsonc: 'application/json',
  yaml: 'text/yaml',
  yml: 'text/yaml',
  toml: 'application/toml',
  rtf: 'application/rtf',
  epub: 'application/epub+zip',

  // Common source & config files (viewable inline as UTF-8 text)
  ini: 'text/plain',
  conf: 'text/plain',
  cfg: 'text/plain',
  env: 'text/plain',
  properties: 'text/plain',
  diff: 'text/plain',
  patch: 'text/plain',
  ts: 'text/plain',
  tsx: 'text/plain',
  mts: 'text/plain',
  cts: 'text/plain',
  jsx: 'text/plain',
  py: 'text/plain',
  rb: 'text/plain',
  go: 'text/plain',
  rs: 'text/plain',
  java: 'text/plain',
  kt: 'text/plain',
  c: 'text/plain',
  h: 'text/plain',
  cpp: 'text/plain',
  hpp: 'text/plain',
  cs: 'text/plain',
  php: 'text/plain',
  sh: 'text/plain',
  bash: 'text/plain',
  zsh: 'text/plain',
  sql: 'text/plain',

  // Images
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  bmp: 'image/bmp',
  tif: 'image/tiff',
  tiff: 'image/tiff',

  // Audio & video
  mp4: 'video/mp4',
  m4v: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  ogv: 'video/ogg',
  mkv: 'video/x-matroska',
  mp3: 'audio/mpeg',
  wav: 'audio/wav',
  ogg: 'audio/ogg',
  m4a: 'audio/mp4',
  flac: 'audio/flac',
  aac: 'audio/aac',

  // Office documents
  doc: 'application/msword',
  docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
  xls: 'application/vnd.ms-excel',
  xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  ppt: 'application/vnd.ms-powerpoint',
  pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation',
  odt: 'application/vnd.oasis.opendocument.text',
  ods: 'application/vnd.oasis.opendocument.spreadsheet',
  odp: 'application/vnd.oasis.opendocument.presentation',

  // Archives, binaries & packages
  zip: 'application/zip',
  tar: 'application/x-tar',
  gz: 'application/gzip',
  tgz: 'application/gzip',
  bz2: 'application/x-bzip2',
  xz: 'application/x-xz',
  '7z': 'application/x-7z-compressed',
  rar: 'application/vnd.rar',
  zst: 'application/zstd',
  whl: 'application/zip',
  wasm: 'application/wasm',

  // Fonts
  woff: 'font/woff',
  woff2: 'font/woff2',
  ttf: 'font/ttf',
  otf: 'font/otf',
}

const ACTIVE_DOCUMENT_MIME_TYPES = new Set([
  'text/html',
  'application/xhtml+xml',
  'image/svg+xml',
])

const UTF8_APPLICATION_MIME_TYPES = new Set([
  'application/json',
  'application/x-ndjson',
  'application/xml',
  'application/xhtml+xml',
  'application/javascript',
  'application/toml',
])

/** Strips parameters and validates syntax of an incoming Content-Type header. */
export function normalizeMimeType(rawHeader: string | undefined): string {
  const base = (rawHeader ?? '').split(';', 1)[0].trim().toLowerCase()
  return base.length <= MIME_TYPE_MAX_LEN && MIME_TYPE_RE.test(base) ? base : 'application/octet-stream'
}

/** Infers a canonical MIME type from a filename's extension, or `undefined` if unknown. */
export function mimeTypeFromFilename(filename: string): string | undefined {
  const match = EXTENSION_RE.exec(filename.trim())
  return match ? EXTENSION_MIME_TYPES[match[1].toLowerCase()] : undefined
}

/**
 * Resolves the canonical MIME type to store/serve for a non-raster attachment: keeps valid
 * non-generic claimed MIME types, and falls back to extension lookup whenever the browser sent
 * an empty or generic `application/octet-stream` type.
 */
export function resolveAttachmentMimeType(claimedHeader: string | undefined, filename: string): string {
  const normalized = normalizeMimeType(claimedHeader)
  if (!GENERIC_MIME_TYPES.has(normalized)) return normalized
  return mimeTypeFromFilename(filename) ?? 'application/octet-stream'
}

/** Formats the HTTP `Content-Type` header, adding `charset=utf-8` for text-based formats. */
export function attachmentContentTypeHeader(mimeType: string): string {
  const base = normalizeMimeType(mimeType)
  if (base.startsWith('text/') || UTF8_APPLICATION_MIME_TYPES.has(base)) {
    return `${base}; charset=utf-8`
  }
  return base
}

/**
 * Per-MIME Content-Security-Policy for served attachments:
 * - Active HTML/XHTML/SVG documents run in a unique opaque origin (`sandbox` without
 *   `allow-same-origin`) so styles, interactive scripts, charts, forms, popups, and client-side
 *   downloads work while remaining completely isolated from Folio's session cookies and APIs.
 * - PDF omits `sandbox` so built-in browser PDF viewers render inline cleanly.
 * - Other types (images, plain text, JSON, media, downloads) stay tightly locked down.
 */
export function attachmentContentSecurityPolicy(mimeType: string): string {
  const base = normalizeMimeType(mimeType)
  if (ACTIVE_DOCUMENT_MIME_TYPES.has(base)) {
    return 'sandbox allow-scripts allow-forms allow-popups allow-popups-to-escape-sandbox allow-downloads allow-modals'
  }
  if (base === 'application/pdf') {
    return "default-src 'self' 'unsafe-inline' blob: data:; object-src 'self' blob:; frame-ancestors 'self'"
  }
  return "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'; sandbox"
}

/** Sanitizes an uploaded filename header (UTF-8 percent-encoded) into a safe single basename. */
export function sanitizeFilename(rawHeader: string | string[] | undefined, fallback: string): string {
  const first = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader
  if (!first) return fallback
  let decoded = first
  try {
    decoded = decodeURIComponent(first)
  } catch {
    // Keep raw if not valid percent-encoding.
  }
  const base = decoded
    .replaceAll('\\', '/')
    .split('/')
    .pop()
    ?.replace(CONTROL_CHARS, '')
    .trim()
  if (!base || base === '.' || base === '..') return fallback
  if (base.length <= ATTACHMENT_FILENAME_MAX) return base
  const extMatch = EXTENSION_RE.exec(base)
  const ext = extMatch ? extMatch[0] : ''
  return `${base.slice(0, ATTACHMENT_FILENAME_MAX - ext.length)}${ext}`
}

export function safeExtensionOf(filename: string): string {
  const match = EXTENSION_RE.exec(filename)
  return match ? `.${match[1].toLowerCase()}` : '.bin'
}

export function contentDisposition(disposition: 'inline' | 'attachment', filename: string): string {
  const ascii = filename
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\;]/g, '_')
    .trim() || 'attachment'
  const rfc5987 = encodeURIComponent(filename).replace(
    /[!'()*]/g,
    ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`,
  )
  return `${disposition}; filename="${ascii}"; filename*=UTF-8''${rfc5987}`
}
