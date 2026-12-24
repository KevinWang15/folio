import { createHash, createHmac } from 'node:crypto'
import { createReadStream, createWriteStream } from 'node:fs'
import { mkdir, rename, stat, unlink, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import type { ReadableStream as NodeReadableStream } from 'node:stream/web'

export interface S3StorageConfig {
  endpoint: URL
  region: string
  bucket: string
  rootPrefix: string
  accessKeyId: string
  secretAccessKey: string
  forcePathStyle: boolean
}

export interface StoredObject {
  stream: Readable
  contentLength: number
  status: 200 | 206
  contentRange?: string
}

export interface AttachmentStorage {
  put(relativePath: string, body: Buffer, options: { contentType: string; sha256: string }): Promise<void>
  putStream(
    relativePath: string,
    createStream: () => Readable,
    options: { contentType: string; sha256: string; sizeBytes: number; signal?: AbortSignal },
  ): Promise<void>
  get(
    relativePath: string,
    options?: { signal?: AbortSignal; range?: { start: number; end: number } },
  ): Promise<StoredObject | null>
  delete(relativePath: string): Promise<void>
}

export class AttachmentStorageError extends Error {
  readonly status?: number
  constructor(message: string, options?: { cause?: unknown; status?: number }) {
    super(message, options)
    this.name = 'AttachmentStorageError'
    this.status = options?.status
  }
}

const EMPTY_SHA256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
const PUT_TIMEOUT_MS = 60_000
const PUT_STREAM_MAX_TIMEOUT_MS = 900_000
const GET_TIMEOUT_MS = 30_000
// eslint-disable-next-line no-control-regex
const CONTROL_CHARS = /[\u0000-\u001f\u007f]/

export function normalizeRootPrefix(raw: string): string {
  const trimmed = raw.trim().replace(/^\/+|\/+$/g, '')
  if (!trimmed) throw new Error('ATTACHMENTS_S3_PREFIX must be a non-empty root directory path')
  const segments = trimmed.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..' || seg.includes('\\') || CONTROL_CHARS.test(seg))) {
    throw new Error(`ATTACHMENTS_S3_PREFIX contains an invalid path segment: ${JSON.stringify(raw)}`)
  }
  return segments.join('/')
}

export function assertRelativeStoragePath(relativePath: string): string {
  if (
    !relativePath
    || relativePath !== relativePath.trim()
    || relativePath.startsWith('/')
    || relativePath.endsWith('/')
    || relativePath.includes('\\')
    || CONTROL_CHARS.test(relativePath)
  ) {
    throw new Error(`Invalid relative attachment storage path: ${JSON.stringify(relativePath)}`)
  }
  const segments = relativePath.split('/')
  if (segments.some(seg => !seg || seg === '.' || seg === '..')) {
    throw new Error(`Invalid relative attachment storage path: ${JSON.stringify(relativePath)}`)
  }
  return relativePath
}

export function createDiskAttachmentStorage(rootDir: string): AttachmentStorage {
  const resolvedRoot = resolve(rootDir)
  const fullPathFor = (relativePath: string): string => {
    const rel = assertRelativeStoragePath(relativePath)
    const target = resolve(resolvedRoot, rel)
    if (target !== resolvedRoot && !target.startsWith(`${resolvedRoot}/`)) {
      throw new Error('Resolved attachment path escaped root directory')
    }
    return target
  }

  return {
    async put(relativePath, body) {
      const target = fullPathFor(relativePath)
      await mkdir(dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
      try {
        await writeFile(tmp, body, { mode: 0o600 })
        await rename(tmp, target)
      } catch (err) {
        await unlink(tmp).catch(() => undefined)
        throw err
      }
    },

    async putStream(relativePath, createStream, { signal }) {
      const target = fullPathFor(relativePath)
      await mkdir(dirname(target), { recursive: true })
      const tmp = `${target}.${process.pid}.${Date.now()}.tmp`
      try {
        await pipeline(createStream(), createWriteStream(tmp, { flags: 'wx', mode: 0o600 }), { signal })
        await rename(tmp, target)
      } catch (err) {
        await unlink(tmp).catch(() => undefined)
        throw err
      }
    },

    async get(relativePath, options) {
      const target = fullPathFor(relativePath)
      let fileSize: number
      try {
        fileSize = (await stat(target)).size
      } catch {
        return null
      }
      if (options?.range) {
        const { start, end } = options.range
        return {
          stream: createReadStream(target, { start, end }),
          contentLength: end - start + 1,
          status: 206,
          contentRange: `bytes ${start}-${end}/${fileSize}`,
        }
      }
      return {
        stream: createReadStream(target),
        contentLength: fileSize,
        status: 200,
      }
    },

    async delete(relativePath) {
      const target = fullPathFor(relativePath)
      await unlink(target).catch(() => undefined)
    },
  }
}

function encodeRfc3986(segment: string): string {
  return encodeURIComponent(segment).replace(/[!'()*]/g, ch => `%${ch.charCodeAt(0).toString(16).toUpperCase()}`)
}

function encodeKeyPath(key: string): string {
  return key.split('/').map(encodeRfc3986).join('/')
}

function sha256Hex(data: string | Buffer): string {
  return createHash('sha256').update(data).digest('hex')
}

function hmac(key: string | Buffer, data: string): Buffer {
  return createHmac('sha256', key).update(data).digest()
}

function formatAmzDate(now: Date): { amzDate: string; dateStamp: string } {
  const iso = now.toISOString().replace(/[:-]|\.\d{3}/g, '')
  return { amzDate: iso, dateStamp: iso.slice(0, 8) }
}

function signS3Request(params: {
  method: 'GET' | 'PUT' | 'DELETE'
  url: URL
  region: string
  accessKeyId: string
  secretAccessKey: string
  payloadSha256: string
  extraHeaders?: Record<string, string>
  now?: Date
}): Record<string, string> {
  const { amzDate, dateStamp } = formatAmzDate(params.now ?? new Date())
  const canonicalHeadersMap: Record<string, string> = {
    host: params.url.host,
    'x-amz-content-sha256': params.payloadSha256,
    'x-amz-date': amzDate,
  }
  for (const [k, v] of Object.entries(params.extraHeaders ?? {})) {
    canonicalHeadersMap[k.toLowerCase()] = v.trim().replace(/\s+/g, ' ')
  }
  const signedHeaderNames = Object.keys(canonicalHeadersMap).sort()
  const canonicalHeaders = signedHeaderNames.map(k => `${k}:${canonicalHeadersMap[k]}\n`).join('')
  const signedHeaders = signedHeaderNames.join(';')

  const canonicalRequest = [
    params.method,
    params.url.pathname || '/',
    '',
    canonicalHeaders,
    signedHeaders,
    params.payloadSha256,
  ].join('\n')

  const credentialScope = `${dateStamp}/${params.region}/s3/aws4_request`
  const stringToSign = [
    'AWS4-HMAC-SHA256',
    amzDate,
    credentialScope,
    sha256Hex(canonicalRequest),
  ].join('\n')

  const kDate = hmac(`AWS4${params.secretAccessKey}`, dateStamp)
  const kRegion = hmac(kDate, params.region)
  const kService = hmac(kRegion, 's3')
  const kSigning = hmac(kService, 'aws4_request')
  const signature = createHmac('sha256', kSigning).update(stringToSign).digest('hex')

  return {
    ...params.extraHeaders,
    'x-amz-content-sha256': params.payloadSha256,
    'x-amz-date': amzDate,
    Authorization: `AWS4-HMAC-SHA256 Credential=${params.accessKeyId}/${credentialScope}, SignedHeaders=${signedHeaders}, Signature=${signature}`,
  }
}

export function createS3AttachmentStorage(config: S3StorageConfig): AttachmentStorage {
  const rootPrefix = normalizeRootPrefix(config.rootPrefix)
  const basePath = config.endpoint.pathname.replace(/\/+$/, '')

  const urlFor = (relativePath: string): URL => {
    const rel = assertRelativeStoragePath(relativePath)
    const key = `${rootPrefix}/${rel}`
    if (config.forcePathStyle) {
      return new URL(`${basePath}/${encodeRfc3986(config.bucket)}/${encodeKeyPath(key)}`, config.endpoint.origin)
    }
    const virtualHost = new URL(config.endpoint.origin)
    virtualHost.hostname = `${config.bucket}.${virtualHost.hostname}`
    return new URL(`${basePath}/${encodeKeyPath(key)}`, virtualHost.origin)
  }

  return {
    async put(relativePath, body, { contentType, sha256 }) {
      const url = urlFor(relativePath)
      const headers = signS3Request({
        method: 'PUT',
        url,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadSha256: sha256,
        extraHeaders: { 'content-type': contentType, 'x-amz-meta-sha256': sha256 },
      })
      let response: Response
      try {
        response = await fetch(url, {
          method: 'PUT',
          headers,
          body: new Uint8Array(body),
          signal: AbortSignal.timeout(PUT_TIMEOUT_MS),
        })
      } catch (cause) {
        throw new AttachmentStorageError('S3 PUT failed: storage endpoint unreachable', { cause })
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new AttachmentStorageError(`S3 PUT rejected with HTTP ${response.status}`, { status: response.status })
      }
      await response.body?.cancel().catch(() => undefined)
    },

    async putStream(relativePath, createStream, { contentType, sha256, sizeBytes, signal }) {
      const url = urlFor(relativePath)
      const headers = signS3Request({
        method: 'PUT',
        url,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadSha256: sha256,
        extraHeaders: {
          'content-type': contentType,
          'content-length': String(sizeBytes),
          'x-amz-meta-sha256': sha256,
        },
      })
      const timeoutMs = Math.min(
        PUT_STREAM_MAX_TIMEOUT_MS,
        Math.max(PUT_TIMEOUT_MS, PUT_TIMEOUT_MS + Math.ceil(sizeBytes / (1024 * 1024)) * 1_000),
      )
      const combined = signal
        ? AbortSignal.any([signal, AbortSignal.timeout(timeoutMs)])
        : AbortSignal.timeout(timeoutMs)
      let response: Response
      try {
        const webBody = Readable.toWeb(createStream()) as ReadableStream<Uint8Array>
        response = await fetch(url, {
          method: 'PUT',
          headers,
          body: webBody,
          duplex: 'half',
          signal: combined,
        } as RequestInit)
      } catch (cause) {
        throw new AttachmentStorageError('S3 streaming PUT failed', { cause })
      }
      if (!response.ok) {
        await response.body?.cancel().catch(() => undefined)
        throw new AttachmentStorageError(`S3 PUT rejected with HTTP ${response.status}`, { status: response.status })
      }
      await response.body?.cancel().catch(() => undefined)
    },

    async get(relativePath, options) {
      const url = urlFor(relativePath)
      const rangeHeader = options?.range ? `bytes=${options.range.start}-${options.range.end}` : undefined
      const headers = signS3Request({
        method: 'GET',
        url,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadSha256: EMPTY_SHA256,
        ...(rangeHeader && { extraHeaders: { range: rangeHeader } }),
      })
      const combined = options?.signal
        ? AbortSignal.any([options.signal, AbortSignal.timeout(GET_TIMEOUT_MS)])
        : AbortSignal.timeout(GET_TIMEOUT_MS)
      let response: Response
      try {
        response = await fetch(url, { method: 'GET', headers, signal: combined })
      } catch (cause) {
        throw new AttachmentStorageError('S3 GET failed: storage endpoint unreachable', { cause })
      }
      if (response.status === 404) {
        await response.body?.cancel().catch(() => undefined)
        return null
      }
      if (!response.ok || !response.body) {
        await response.body?.cancel().catch(() => undefined)
        throw new AttachmentStorageError(`S3 GET rejected with HTTP ${response.status}`, { status: response.status })
      }
      const len = Number(response.headers.get('content-length') ?? 0)
      return {
        stream: Readable.fromWeb(response.body as NodeReadableStream),
        contentLength: Number.isFinite(len) ? len : 0,
        status: response.status === 206 ? 206 : 200,
        contentRange: response.headers.get('content-range') ?? undefined,
      }
    },

    async delete(relativePath) {
      const url = urlFor(relativePath)
      const headers = signS3Request({
        method: 'DELETE',
        url,
        region: config.region,
        accessKeyId: config.accessKeyId,
        secretAccessKey: config.secretAccessKey,
        payloadSha256: EMPTY_SHA256,
      })
      let response: Response
      try {
        response = await fetch(url, { method: 'DELETE', headers, signal: AbortSignal.timeout(PUT_TIMEOUT_MS) })
      } catch (cause) {
        throw new AttachmentStorageError('S3 DELETE failed: storage endpoint unreachable', { cause })
      }
      await response.body?.cancel().catch(() => undefined)
      if (!response.ok && response.status !== 404) {
        throw new AttachmentStorageError(`S3 DELETE rejected with HTTP ${response.status}`, { status: response.status })
      }
    },
  }
}

export function storagePathFor(id: string, ext: string, now = new Date()): string {
  const yyyy = String(now.getUTCFullYear())
  const mm = String(now.getUTCMonth() + 1).padStart(2, '0')
  const dd = String(now.getUTCDate()).padStart(2, '0')
  return join(`${yyyy}/${mm}/${dd}`, `${id}${ext}`).replaceAll('\\', '/')
}
