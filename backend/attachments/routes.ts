import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, unlink, writeFile } from 'node:fs/promises'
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
import { authorize } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { can, canWriteAnyDocument, GLOBAL, onDocument } from '../access/policy.ts'
import type { Authentication } from '../auth/authentication.ts'
import { uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'

const SAFE_IMAGE_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'])
const SAFE_VIDEO_MIMES = new Set(['video/mp4', 'video/webm'])

function detectMagicMime(buf: Buffer, declared: string): string {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) return 'image/png'
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'image/jpeg'
  if (buf.length >= 6 && (buf.subarray(0, 6).toString('ascii') === 'GIF87a' || buf.subarray(0, 6).toString('ascii') === 'GIF89a')) return 'image/gif'
  if (buf.length >= 12 && buf.subarray(0, 4).toString('ascii') === 'RIFF' && buf.subarray(8, 12).toString('ascii') === 'WEBP') return 'image/webp'
  // ISO Base Media File Format (`ftyp` box) for AVIF and MP4
  if (buf.length >= 12 && buf.subarray(4, 8).toString('ascii') === 'ftyp') {
    const brand = buf.subarray(8, 12).toString('ascii')
    if (brand === 'avif' || brand === 'avis' || brand === 'mif1') return 'image/avif'
    if (brand === 'isom' || brand === 'iso2' || brand === 'mp41' || brand === 'mp42' || brand === 'M4V ' || brand === 'qt  ') return 'video/mp4'
  }
  // EBML header for WebM/Matroska
  if (buf.length >= 4 && buf[0] === 0x1a && buf[1] === 0x45 && buf[2] === 0xdf && buf[3] === 0xa3) {
    return declared === 'video/webm' ? 'video/webm' : 'application/octet-stream'
  }
  if (buf.length >= 4 && buf.subarray(0, 4).toString('ascii') === '%PDF') return 'application/pdf'
  // Never trust claimed inline image/video/HTML/SVG MIME types without verified magic bytes.
  if (
    declared.startsWith('image/')
    || declared.startsWith('video/')
    || declared === 'text/html'
    || declared === 'application/xhtml+xml'
  ) {
    return 'application/octet-stream'
  }
  return declared || 'application/octet-stream'
}

function safeDecodeFilename(raw: string): string {
  let decoded: string
  try {
    decoded = decodeURIComponent(raw)
  } catch {
    decoded = raw
  }
  return decoded.replace(/[/\\?%*:|"<>]/g, '_').slice(0, 200) || 'upload.bin'
}

export function attachmentRoutes(
  app: FastifyInstance,
  { db, authn, shares, attachmentsDir }: { db: Database; authn: Authentication; shares: ShareRepository; attachmentsDir: string },
) {
  // Encapsulate binary content-type parsers so they ONLY apply to POST /api/attachments
  // and never override Fastify's built-in `application/json` parser on sibling API routes.
  app.register(async uploadScope => {
    const parseBinary = (_request: unknown, payload: Buffer, done: (err: Error | null, body?: Buffer) => void) =>
      done(null, payload)
    uploadScope.addContentTypeParser(/^image\/.+$/, { parseAs: 'buffer', bodyLimit: ATTACHMENT_MAX_BYTES }, parseBinary)
    uploadScope.addContentTypeParser(/^video\/.+$/, { parseAs: 'buffer', bodyLimit: ATTACHMENT_MAX_BYTES }, parseBinary)
    uploadScope.addContentTypeParser(
      [
        'application/pdf',
        'application/octet-stream',
        'application/zip',
        'application/json',
        'text/plain',
        'text/markdown',
        'text/csv',
        'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'application/vnd.openxmlformats-officedocument.presentationml.presentation',
      ],
      { parseAs: 'buffer', bodyLimit: ATTACHMENT_MAX_BYTES },
      parseBinary,
    )

    uploadScope.post<{ Querystring: { kind?: AttachmentKind; documentId?: string; shareToken?: string; sharePassword?: string } }>(
    ATTACHMENTS_PATH,
    {
      bodyLimit: ATTACHMENT_MAX_BYTES,
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            kind: { type: 'string', enum: ['image', 'video', 'file', 'avatar'] },
            documentId: uuid,
            shareToken: { type: 'string', maxLength: 120 },
            sharePassword: { type: 'string', maxLength: 128 },
          },
        },
      },
    },
    async (request, reply): Promise<UploadedAttachment> => {
      const user = await authn.reader(request, 'attachments:write')
      const requestedKind = request.query.kind
      const documentId = request.query.documentId ?? null
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = await shares.resolveOptional(shareToken, { signedIn: user !== null, password: sharePassword, clientIp: request.ip })

      if (!user && !share) throw new ApiProblem('signInRequired')
      const reader = await loadReader(db, user?.id ?? null)

      let ownerIdForRecord: string | null = user?.id ?? null
      // Strict RBAC authorization before touching disk or database
      if (requestedKind === 'avatar') {
        if (!user) throw new ApiProblem('signInRequired')
        authorize(reader, 'setting.write')
      } else if (documentId) {
        const { rows: [doc] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
          `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
             FROM documents d
             JOIN spaces sp ON sp.id = d.space_id
            WHERE d.id = $1 AND d.trashed_at IS NULL`,
          [documentId],
        )
        if (!doc) throw new ApiProblem('documentNotFound')
        const effective = withShareGrant(reader, share, doc)
        authorize(effective, 'doc.write', onDocument(doc), { ownerId: doc.ownerId })
        ownerIdForRecord = user?.id ?? doc.ownerId
      } else {
        if (!user) throw new ApiProblem('signInRequired')
        if (!canWriteAnyDocument(reader.principal)) {
          throw new ApiProblem('missingCapability', { detail: 'You need doc.write or doc.create to upload attachments.' })
        }
      }

      const body = request.body
      if (!Buffer.isBuffer(body) || body.byteLength === 0) {
        throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
      }
      const rawContentType = String(request.headers['content-type'] ?? 'application/octet-stream').split(';')[0].trim().toLowerCase()
      const mimeType = detectMagicMime(body, rawContentType)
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

      const filename = safeDecodeFilename(String(request.headers['x-attachment-filename'] ?? 'upload.bin'))
      const id = randomUUID()
      const storageKey = `${id.slice(0, 2)}/${id}`
      const sha256 = createHash('sha256').update(body).digest('hex')

      const dir = join(attachmentsDir, id.slice(0, 2))
      const fullPath = join(attachmentsDir, storageKey)
      await mkdir(dir, { recursive: true })
      await writeFile(fullPath, body)

      try {
        await db.query(
          `INSERT INTO attachments (id, owner_id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [id, ownerIdForRecord, documentId, kind, filename, mimeType, body.byteLength, storageKey, sha256],
        )

        if (kind === 'avatar' && user) {
          await db.query('UPDATE users SET avatar_id = $2 WHERE id = $1', [user.id, id])
        }
      } catch (err) {
        await unlink(fullPath).catch(() => undefined)
        throw err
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
  })

  app.get<{ Params: { id: string }; Querystring: { download?: string; shareToken?: string; sharePassword?: string } }>(
    `${ATTACHMENTS_PATH}/:id`,
    { schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } } },
    async (request, reply) => {
      const user = await authn.reader(request, 'docs:read')
      const reader = await loadReader(db, user?.id ?? null)

      const { rows: [row] } = await db.query<{
        ownerId: string
        documentId: string | null
        kind: AttachmentKind
        filename: string
        mimeType: string
        storageKey: string
        docSpaceId: string | null
        docOrgNodeId: string | null
        docOwnerId: string | null
      }>(
        `SELECT a.owner_id AS "ownerId", a.document_id AS "documentId", a.kind,
                a.filename, a.mime_type AS "mimeType", a.storage_key AS "storageKey",
                d.space_id AS "docSpaceId", sp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
           FROM attachments a
           LEFT JOIN documents d ON d.id = a.document_id AND d.trashed_at IS NULL
           LEFT JOIN spaces sp ON sp.id = d.space_id
          WHERE a.id = $1`,
        [request.params.id],
      )
      if (!row) throw new ApiProblem('attachmentNotFound')

      // Every attachment read goes strictly through policy.ts — never serves private files unauthenticated.
      if (row.documentId !== null) {
        if (!row.docSpaceId || !row.docOwnerId) throw new ApiProblem('attachmentNotFound')
        const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
        const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
        const share = await shares.resolveOptional(shareToken, { signedIn: user !== null, password: sharePassword, clientIp: request.ip })
        const docTarget = { id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
        const effective = withShareGrant(reader, share, docTarget)
        if (!can(effective.tree, effective.principal, 'doc.read', onDocument(docTarget), { ownerId: row.docOwnerId })) {
          throw new ApiProblem('attachmentNotFound')
        }
      } else if (row.kind === 'avatar') {
        const maySeeAvatar =
          can(reader.tree, reader.principal, 'people.read', GLOBAL)
          || can(reader.tree, reader.principal, 'user.read', GLOBAL)
          || (reader.principal.userId === row.ownerId && can(reader.tree, reader.principal, 'setting.read', GLOBAL))
        if (!maySeeAvatar) throw new ApiProblem('attachmentNotFound')
      } else {
        if (reader.principal.userId !== row.ownerId || !canWriteAnyDocument(reader.principal)) {
          throw new ApiProblem('attachmentNotFound')
        }
      }

      let data: Buffer
      try {
        data = await readFile(join(attachmentsDir, row.storageKey))
      } catch {
        throw new ApiProblem('attachmentNotFound')
      }
      reply.header('X-Content-Type-Options', 'nosniff')
      reply.header('Content-Security-Policy', "default-src 'none'; img-src 'self'; media-src 'self'; sandbox")
      reply.header('Cache-Control', 'private, max-age=3600')
      const disposition = request.query.download === '1' || (!SAFE_IMAGE_MIMES.has(row.mimeType) && !SAFE_VIDEO_MIMES.has(row.mimeType))
        ? 'attachment'
        : 'inline'
      reply.header('Content-Disposition', `${disposition}; filename*=UTF-8''${encodeURIComponent(row.filename)}`)
      return reply.type(row.mimeType).send(data)
    },
  )
}
