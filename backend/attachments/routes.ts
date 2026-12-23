import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { FastifyInstance } from 'fastify'
import {
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PATH,
  attachmentUrl,
  type AttachmentKind,
  type UploadedAttachment,
} from '#shared/notifications.ts'
import type { Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { Authentication } from '../auth/authentication.ts'
import { uuid } from '../schemas.ts'

const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const SAFE_VIDEO_MIMES = new Set(['video/mp4', 'video/webm'])

function detectMagicMime(buf: Buffer, declared: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf'
  if (declared === 'image/svg+xml' || declared === 'text/html') return 'application/octet-stream'
  return declared || 'application/octet-stream'
}

export function attachmentRoutes(
  app: FastifyInstance,
  { db, authn, attachmentsDir }: { db: Database; authn: Authentication; attachmentsDir: string },
) {
  app.addContentTypeParser(
    ['image/*', 'video/*', 'application/pdf', 'application/octet-stream', 'application/zip', 'text/plain', 'text/markdown', 'text/csv'],
    { parseAs: 'buffer', bodyLimit: ATTACHMENT_MAX_BYTES },
    (_request, payload, done) => done(null, payload),
  )

  app.post<{ Querystring: { kind?: AttachmentKind; documentId?: string } }>(
    ATTACHMENTS_PATH,
    { bodyLimit: ATTACHMENT_MAX_BYTES },
    async (request, reply): Promise<UploadedAttachment> => {
      const user = await authn.require(request, 'attachments:write')
      const body = request.body
      if (!Buffer.isBuffer(body) || body.byteLength === 0) {
        throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
      }
      const rawContentType = String(request.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim().toLowerCase()
      const mimeType = detectMagicMime(body, rawContentType)
      const requestedKind = request.query.kind
      const kind: AttachmentKind =
        requestedKind === 'avatar'
          ? 'avatar'
          : SAFE_IMAGE_MIMES.has(mimeType)
            ? 'image'
            : SAFE_VIDEO_MIMES.has(mimeType)
              ? 'video'
              : 'file'

      if ((kind === 'image' || kind === 'avatar') && body.byteLength > ATTACHMENT_IMAGE_MAX_BYTES) {
        throw new ApiProblem('payloadTooLarge')
      }
      if (kind === 'avatar' && !SAFE_IMAGE_MIMES.has(mimeType)) {
        throw new ApiProblem('unsupportedMediaType', { detail: 'Avatar must be PNG, JPEG, WebP, GIF, or AVIF.' })
      }

      const rawFilename = String(request.headers['x-attachment-filename'] ?? 'upload.bin')
      const filename = decodeURIComponent(rawFilename).replace(/[/\\?%*:|"<>]/g, '_').slice(0, 200) || 'upload.bin'
      const id = randomUUID()
      const storageKey = `${id.slice(0, 2)}/${id}`
      const sha256 = createHash('sha256').update(body).digest('hex')

      const dir = join(attachmentsDir, id.slice(0, 2))
      await mkdir(dir, { recursive: true })
      await writeFile(join(attachmentsDir, storageKey), body)

      await db.query(
        `INSERT INTO attachments (id, owner_id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [id, user.id, request.query.documentId ?? null, kind, filename, mimeType, body.byteLength, storageKey, sha256],
      )

      if (kind === 'avatar') {
        await db.query('UPDATE users SET avatar_id = $2 WHERE id = $1', [user.id, id])
      }

      const result: UploadedAttachment = {
        id,
        kind,
        filename,
        mimeType,
        sizeBytes: body.byteLength,
        url: attachmentUrl(id),
      }
      return reply.status(201).send(result)
    },
  )

  app.get<{ Params: { id: string }; Querystring: { download?: string } }>(
    `${ATTACHMENTS_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const { rows: [row] } = await db.query<{
        filename: string
        mimeType: string
        storageKey: string
      }>(
        'SELECT filename, mime_type AS "mimeType", storage_key AS "storageKey" FROM attachments WHERE id = $1',
        [request.params.id],
      )
      if (!row) throw new ApiProblem('attachmentNotFound')
      let data: Buffer
      try {
        data = await readFile(join(attachmentsDir, row.storageKey))
      } catch {
        throw new ApiProblem('attachmentNotFound')
      }
      reply.header('X-Content-Type-Options', 'nosniff')
      reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox")
      reply.header('Cache-Control', 'private, max-age=31536000, immutable')
      const disposition = request.query.download === '1' || (!SAFE_IMAGE_MIMES.has(row.mimeType) && !SAFE_VIDEO_MIMES.has(row.mimeType))
        ? 'attachment'
        : 'inline'
      reply.header('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(row.filename)}`)
      return reply.type(row.mimeType).send(data)
    },
  )
}
