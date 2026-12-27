import { createHash, randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream, createWriteStream } from 'node:fs'
import { readFile, unlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { finished } from 'node:stream/promises'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import sharp from 'sharp'
import { GROUPS_PATH } from '#shared/access.ts'
import {
  ATTACHMENT_FILENAME_HEADER,
  ATTACHMENT_IMAGE_MAX_BYTES,
  ATTACHMENT_IMAGE_MIME_TYPES,
  ATTACHMENT_MAX_BYTES,
  ATTACHMENTS_PATH,
  AVATAR_ATTACHMENT_PATH,
  AVATAR_DIMENSION,
  AVATAR_UPLOAD_MAX_BYTES,
  attachmentDownloadPath,
  attachmentUrl,
  isPlayableVideoAttachment,
  type AttachmentImageMimeType,
  type AttachmentKind,
  type AttachmentMetadata,
  type UploadAvatarResponse,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { DOCS_PATH } from '#shared/documents.ts'
import { isUuid } from '#shared/ids.ts'
import type { Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { can, canWriteAnyDocument, GLOBAL, onDocument } from '../access/policy.ts'
import { cookieNames, type Authentication, type SignedInUser } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { uuid } from '../schemas.ts'
import type { ShareRepository } from '../shares/repository.ts'
import {
  attachmentContentSecurityPolicy,
  attachmentContentTypeHeader,
  contentDisposition,
  normalizeMimeType,
  resolveAttachmentMimeType,
  safeExtensionOf,
  sanitizeFilename,
} from './mime.ts'
import { AttachmentStorageError, storagePathFor, type AttachmentStorage } from './storage.ts'

const SAFE_INLINE_IMAGES = new Set<string>(ATTACHMENT_IMAGE_MIME_TYPES)

const FORMAT_TO_MIME: Record<string, { mime: AttachmentImageMimeType; ext: string }> = {
  png: { mime: 'image/png', ext: '.png' },
  jpeg: { mime: 'image/jpeg', ext: '.jpg' },
  webp: { mime: 'image/webp', ext: '.webp' },
  gif: { mime: 'image/gif', ext: '.gif' },
  avif: { mime: 'image/avif', ext: '.avif' },
}

function parseContentLength(header: string | string[] | undefined): number | undefined {
  const raw = Array.isArray(header) ? header[0] : header
  if (!raw) return undefined
  const value = Number(raw.trim())
  return Number.isSafeInteger(value) && value >= 0 ? value : undefined
}

function matchesIfNoneMatch(header: string | string[] | undefined, etag: string): boolean {
  const raw = Array.isArray(header) ? header.join(',') : header
  if (!raw) return false
  return raw.split(',').some(part => {
    const token = part.trim()
    return token === '*' || token === etag || token === `W/${etag}`
  })
}

function parseByteRange(header: string | string[] | undefined, totalSize: number): { start: number; end: number } | 'unsatisfiable' | null {
  const raw = (Array.isArray(header) ? header[0] : header)?.trim()
  if (!raw || totalSize <= 0) return null
  const match = /^bytes=(\d*)-(\d*)$/i.exec(raw)
  if (!match) return null
  const [, rawStart, rawEnd] = match
  if (!rawStart && !rawEnd) return 'unsatisfiable'
  let start: number
  let end: number
  if (!rawStart) {
    const suffix = Number(rawEnd)
    if (!Number.isSafeInteger(suffix) || suffix <= 0) return 'unsatisfiable'
    start = Math.max(0, totalSize - suffix)
    end = totalSize - 1
  } else {
    start = Number(rawStart)
    end = rawEnd ? Math.min(totalSize - 1, Number(rawEnd)) : totalSize - 1
  }
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start < 0 || start >= totalSize || end < start) {
    return 'unsatisfiable'
  }
  return { start, end }
}

async function verifyRasterImage(
  body: Buffer,
  maxBytes = ATTACHMENT_IMAGE_MAX_BYTES,
): Promise<{ mime: AttachmentImageMimeType; ext: string }> {
  if (body.byteLength > maxBytes) {
    throw new ApiProblem('payloadTooLarge')
  }
  let format: string | undefined
  try {
    const meta = await sharp(body, { limitInputPixels: 64_000_000 }).metadata()
    format = meta.format
  } catch {
    throw new ApiProblem('unsupportedMediaType', { detail: 'Invalid or corrupted image file.' })
  }
  const verified = format ? FORMAT_TO_MIME[format] : undefined
  if (!verified) {
    throw new ApiProblem('unsupportedMediaType', { detail: 'Image must be PNG, JPEG, WebP, GIF, or AVIF.' })
  }
  return verified
}

async function normalizeAvatarImage(body: Buffer): Promise<Buffer> {
  await verifyRasterImage(body, AVATAR_UPLOAD_MAX_BYTES)
  try {
    return await sharp(body, { limitInputPixels: 64_000_000 })
      .rotate()
      .resize(AVATAR_DIMENSION, AVATAR_DIMENSION, {
        fit: 'cover',
        position: 'centre',
        kernel: sharp.kernel.lanczos3,
      })
      .webp({ quality: 88, effort: 4 })
      .toBuffer()
  } catch {
    throw new ApiProblem('unsupportedMediaType', { detail: 'Could not process avatar image.' })
  }
}

function webpFilenameOf(rawHeader: string | string[] | undefined, fallbackStem: string): string {
  const sanitized = sanitizeFilename(rawHeader, `${fallbackStem}.webp`)
  const stem = sanitized.replace(/\.([a-z0-9]{1,16})$/i, '') || fallbackStem
  return `${stem.slice(0, 240)}.webp`
}

/**
 * Streams an incoming HTTP upload directly to a private temp file while counting bytes and
 * hashing SHA-256 incrementally, keeping server RAM usage flat even for 500 MB files.
 */
async function spoolUploadToTempFile(
  payload: Readable,
  maxBytes: number,
  tmpPath: string,
): Promise<{ sizeBytes: number; sha256: string }> {
  const hash = createHash('sha256')
  const out = createWriteStream(tmpPath, { flags: 'wx', mode: 0o600 })
  let sizeBytes = 0
  const outFailure: { error: Error | null } = { error: null }
  out.on('error', error => {
    outFailure.error = error
  })
  try {
    for await (const rawChunk of payload) {
      if (outFailure.error) throw outFailure.error
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk as Uint8Array)
      sizeBytes += chunk.byteLength
      if (sizeBytes > maxBytes) {
        payload.resume()
        throw new ApiProblem('payloadTooLarge')
      }
      hash.update(chunk)
      if (!out.write(chunk)) {
        await once(out, 'drain')
      }
    }
    if (outFailure.error) throw outFailure.error
    out.end()
    await finished(out)
    return { sizeBytes, sha256: hash.digest('hex') }
  } catch (error) {
    out.destroy()
    throw error
  }
}

interface AuthorizedUpload {
  user: SignedInUser | null
  requestedKind?: AttachmentKind
  documentId: string | null
  ownerIdForRecord: string | null
}

interface AttachmentRowWithDoc {
  id: string
  ownerId: string
  documentId: string | null
  kind: AttachmentKind
  filename: string
  mimeType: string
  sizeBytes: number | string
  storageKey: string
  sha256: string
  createdAt: Date
  docSpaceId: string | null
  docOrgNodeId: string | null
  docOwnerId: string | null
}

export function attachmentRoutes(
  app: FastifyInstance,
  {
    db,
    authn,
    shares,
    storage,
    secure,
  }: {
    db: Database
    authn: Authentication
    shares: ShareRepository
    storage: AttachmentStorage
    secure: boolean
  },
) {
  const { shareUnlock: SHARE_UNLOCK_COOKIE } = cookieNames(secure)
  const authorizedUploads = new WeakMap<FastifyRequest, AuthorizedUpload>()

  async function loadAndAuthorizeAttachmentRead(
    request: FastifyRequest,
    attachmentId: string,
  ): Promise<AttachmentRowWithDoc> {
    const user = await authn.reader(request, 'attachments:read')
    const reader = await loadReader(db, user?.id ?? null)

    const { rows: [row] } = await db.query<AttachmentRowWithDoc>(
      `SELECT a.id, a.owner_id AS "ownerId", a.document_id AS "documentId", a.kind,
              a.filename, a.mime_type AS "mimeType", a.size_bytes AS "sizeBytes",
              a.storage_key AS "storageKey", a.sha256, a.created_at AS "createdAt",
              d.space_id AS "docSpaceId", sp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
         FROM attachments a
         LEFT JOIN documents d ON d.id = a.document_id AND d.trashed_at IS NULL
         LEFT JOIN spaces sp ON sp.id = d.space_id
        WHERE a.id = $1`,
      [attachmentId],
    )
    if (!row) throw new ApiProblem('attachmentNotFound')

    // Every attachment read goes strictly through policy.ts — never serves private files unauthenticated.
    if (row.documentId !== null) {
      if (!row.docSpaceId || !row.docOwnerId) throw new ApiProblem('attachmentNotFound')
      const query = (request.query ?? {}) as { shareToken?: string; sharePassword?: string; shareRef?: string }
      const ref = query.shareRef
      const mediaToken = typeof ref === 'string' && isUuid(ref)
        ? request.cookies[`${SHARE_UNLOCK_COOKIE}_media_${ref}`] : undefined
      const shareToken = mediaToken ?? query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = await shares.resolveOptional(shareToken, {
        signedIn: user !== null,
        password: sharePassword,
        unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
        clientIp: request.ip,
      })
      const docTarget = { id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
      const effective = withShareGrant(reader, share, docTarget)
      if (!can(effective.tree, effective.principal, 'doc.read', onDocument(docTarget), { ownerId: row.docOwnerId })) {
        throw new ApiProblem('attachmentNotFound')
      }
    } else if (row.kind === 'avatar') {
      const maySeeAvatar =
        can(reader.tree, reader.principal, 'people.read', GLOBAL)
        || can(reader.tree, reader.principal, 'user.read', GLOBAL)
        || can(reader.tree, reader.principal, 'group.read', GLOBAL)
        || (reader.principal.userId === row.ownerId && can(reader.tree, reader.principal, 'setting.read', GLOBAL))
      if (!maySeeAvatar) throw new ApiProblem('attachmentNotFound')
    } else {
      if (reader.principal.userId !== row.ownerId || !canWriteAnyDocument(reader.principal)) {
        throw new ApiProblem('attachmentNotFound')
      }
    }
    return row
  }

  async function persistNormalizedAvatar(
    rawBody: Buffer,
    rawFilename: string | string[] | undefined,
    uploader: SignedInUser,
    target: { kind: 'user'; userId: string } | { kind: 'group'; groupId: string },
  ): Promise<{ id: string; filename: string; sizeBytes: number; url: string }> {
    if (rawBody.byteLength === 0) {
      throw new ApiProblem('invalidInput', { detail: 'Empty avatar body.' })
    }
    const webp = await normalizeAvatarImage(rawBody)
    const filename = webpFilenameOf(rawFilename, 'avatar')
    const id = randomUUID()
    const sha256 = createHash('sha256').update(webp).digest('hex')
    const storageKey = storagePathFor(id, '.webp')

    try {
      await storage.put(storageKey, webp, { contentType: 'image/webp', sha256 })
    } catch (err) {
      if (err instanceof AttachmentStorageError) {
        throw new ApiProblem('internal', { message: 'Attachment storage is currently unavailable.' })
      }
      throw err
    }

    let supersededKey: string | null = null
    try {
      await transaction(db, async client => {
        const prev = target.kind === 'user'
          ? await client.query<{ id: string; storageKey: string }>(
              `SELECT a.id, a.storage_key AS "storageKey"
                 FROM users u
                 JOIN attachments a ON a.id = u.avatar_id
                WHERE u.id = $1`,
              [target.userId],
            )
          : await client.query<{ id: string; storageKey: string }>(
              `SELECT a.id, a.storage_key AS "storageKey"
                 FROM groups g
                 JOIN attachments a ON a.id = g.avatar_id
                WHERE g.id = $1`,
              [target.groupId],
            )

        await client.query(
          `INSERT INTO attachments (id, owner_id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
           VALUES ($1, $2, NULL, 'avatar', $3, 'image/webp', $4, $5, $6)`,
          [id, uploader.id, filename, webp.byteLength, storageKey, sha256],
        )

        if (target.kind === 'user') {
          await client.query('UPDATE users SET avatar_id = $2 WHERE id = $1', [target.userId, id])
        } else {
          const updated = await client.query('UPDATE groups SET avatar_id = $2 WHERE id = $1 RETURNING id', [target.groupId, id])
          if (updated.rows.length === 0) throw new ApiProblem('notFound', { detail: 'Group not found.' })
        }

        if (prev.rows[0]) {
          await client.query('DELETE FROM attachments WHERE id = $1', [prev.rows[0].id])
          supersededKey = prev.rows[0].storageKey
        }
      })
    } catch (err) {
      await storage.delete(storageKey).catch(() => undefined)
      throw err
    }

    if (supersededKey) {
      await storage.delete(supersededKey).catch(() => undefined)
    }

    return { id, filename, sizeBytes: webp.byteLength, url: attachmentUrl(id) }
  }

  // Streaming upload scope for arbitrary attachment types (images, videos, HTML, PDFs, code, archives up to 500 MB).
  app.register(async streamScope => {
    streamScope.removeAllContentTypeParsers()
    streamScope.addContentTypeParser('*', (_req, payload, done) => {
      done(null, payload)
    })

    // Authorize and enforce declared Content-Length BEFORE spooling bytes to temp storage.
    streamScope.addHook('preParsing', async request => {
      const q = (request.query ?? {}) as { kind?: string; documentId?: string; shareToken?: string; sharePassword?: string }
      const requestedKind = q.kind as AttachmentKind | undefined
      if (requestedKind !== undefined && !['image', 'video', 'file', 'avatar'].includes(requestedKind)) {
        throw new ApiProblem('invalidInput', { detail: 'Invalid attachment kind.' })
      }
      const documentId = q.documentId ?? null
      if (documentId !== null && !isUuid(documentId)) {
        throw new ApiProblem('invalidInput', { detail: 'Invalid documentId.' })
      }
      if (requestedKind === 'avatar' && documentId !== null) {
        throw new ApiProblem('invalidInput', { detail: 'Avatar uploads cannot be bound to a document.' })
      }

      const user = await authn.reader(request, 'attachments:write')
      const shareToken = q.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = q.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = await shares.resolveOptional(shareToken, {
        signedIn: user !== null,
        password: sharePassword,
        unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
        clientIp: request.ip,
      })

      if (!user && !share) throw new ApiProblem('signInRequired')
      const reader = await loadReader(db, user?.id ?? null)

      let ownerIdForRecord: string | null = user?.id ?? null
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

      const claimedMime = normalizeMimeType(request.headers['content-type'])
      const maxBytes =
        requestedKind === 'avatar'
          ? AVATAR_UPLOAD_MAX_BYTES
          : requestedKind === 'image' || (requestedKind !== 'file' && requestedKind !== 'video' && SAFE_INLINE_IMAGES.has(claimedMime))
            ? ATTACHMENT_IMAGE_MAX_BYTES
            : ATTACHMENT_MAX_BYTES
      const declaredBytes = parseContentLength(request.headers['content-length'])
      if (declaredBytes !== undefined && declaredBytes > maxBytes) {
        throw new ApiProblem('payloadTooLarge')
      }

      authorizedUploads.set(request, { user, requestedKind, documentId, ownerIdForRecord })
    })

    streamScope.post<{
      Body: Readable
      Querystring: { kind?: AttachmentKind; documentId?: string; shareToken?: string; sharePassword?: string }
    }>(
      ATTACHMENTS_PATH,
      {
        config: routeAccess.reader(),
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
        const authCtx = authorizedUploads.get(request)
        if (!authCtx) throw new ApiProblem('signInRequired')
        const { user, requestedKind, documentId, ownerIdForRecord } = authCtx
        const payload = request.body
        if (!(payload instanceof Readable)) {
          throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
        }

        const claimedMime = normalizeMimeType(request.headers['content-type'])
        const treatAsAvatar = requestedKind === 'avatar'
        const treatAsImage =
          !treatAsAvatar
          && (requestedKind === 'image' || (requestedKind !== 'file' && requestedKind !== 'video' && SAFE_INLINE_IMAGES.has(claimedMime)))
        const maxBytes = treatAsAvatar
          ? AVATAR_UPLOAD_MAX_BYTES
          : treatAsImage
            ? ATTACHMENT_IMAGE_MAX_BYTES
            : ATTACHMENT_MAX_BYTES

        const id = randomUUID()
        const tmpPath = join(tmpdir(), `folio-upload-${id}.tmp`)

        try {
          const { sizeBytes, sha256 } = await spoolUploadToTempFile(payload, maxBytes, tmpPath)
          if (sizeBytes === 0) {
            throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
          }

          if (treatAsAvatar) {
            if (!user) throw new ApiProblem('signInRequired')
            const rawBuf = await readFile(tmpPath)
            const saved = await persistNormalizedAvatar(
              rawBuf,
              request.headers[ATTACHMENT_FILENAME_HEADER],
              user,
              { kind: 'user', userId: user.id },
            )
            reply.header('Cache-Control', 'no-store')
            return reply.status(201).send({
              id: saved.id,
              kind: 'avatar',
              filename: saved.filename,
              mimeType: 'image/webp',
              sizeBytes: saved.sizeBytes,
              url: saved.url,
            })
          }

          let kind: AttachmentKind
          let mimeType: string
          let ext: string
          let fallbackName: string
          let imageBuffer: Buffer | undefined

          if (treatAsImage) {
            imageBuffer = await readFile(tmpPath)
            const verified = await verifyRasterImage(imageBuffer)
            kind = 'image'
            mimeType = verified.mime
            ext = verified.ext
            fallbackName = `image${verified.ext}`
          } else {
            const rawName = sanitizeFilename(request.headers[ATTACHMENT_FILENAME_HEADER], 'attachment')
            mimeType = resolveAttachmentMimeType(request.headers['content-type'], rawName)
            kind = isPlayableVideoAttachment(mimeType, rawName) ? 'video' : 'file'
            ext = safeExtensionOf(rawName)
            fallbackName = 'attachment'
          }

          const filename = sanitizeFilename(request.headers[ATTACHMENT_FILENAME_HEADER], fallbackName)
          const storageKey = storagePathFor(id, ext)

          const uploadAbort = new AbortController()
          const onReplyClose = () => {
            if (!reply.raw.writableEnded) uploadAbort.abort()
          }
          reply.raw.on('close', onReplyClose)

          try {
            if (imageBuffer) {
              await storage.put(storageKey, imageBuffer, { contentType: mimeType, sha256 })
            } else {
              await storage.putStream(storageKey, () => createReadStream(tmpPath), {
                contentType: mimeType,
                sha256,
                sizeBytes,
                signal: uploadAbort.signal,
              })
            }
          } catch (err) {
            if (err instanceof AttachmentStorageError) {
              throw new ApiProblem('internal', { message: 'Attachment storage is currently unavailable.' })
            }
            throw err
          } finally {
            reply.raw.off('close', onReplyClose)
          }

          try {
            await db.query(
              `INSERT INTO attachments (id, owner_id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
               VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
              [id, ownerIdForRecord, documentId, kind, filename, mimeType, sizeBytes, storageKey, sha256],
            )
          } catch (err) {
            await storage.delete(storageKey).catch(() => undefined)
            throw err
          }

          reply.header('Cache-Control', 'no-store')
          return reply.status(201).send({
            id,
            kind,
            filename,
            mimeType,
            sizeBytes,
            url: attachmentUrl(id),
          })
        } finally {
          await unlink(tmpPath).catch(() => undefined)
        }
      },
    )
  })

  // Buffered avatar upload scope (<= 5 MB for sharp normalization to 512x512 WebP).
  app.register(async avatarScope => {
    const authorizedAvatarUser = new WeakMap<FastifyRequest, SignedInUser>()
    avatarScope.removeAllContentTypeParsers()
    avatarScope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: AVATAR_UPLOAD_MAX_BYTES }, (_req, body, done) => {
      done(null, body)
    })

    avatarScope.post<{ Body: Buffer }>(
      AVATAR_ATTACHMENT_PATH,
      {
        config: routeAccess.authenticated(),
        bodyLimit: AVATAR_UPLOAD_MAX_BYTES,
        preParsing: async request => {
          const user = await authn.require(request, 'attachments:write')
          const reader = await loadReader(db, user.id)
          authorize(reader, 'setting.write')
          authorizedAvatarUser.set(request, user)
        },
      },
      async (request, reply): Promise<UploadAvatarResponse> => {
        const user = authorizedAvatarUser.get(request)
        if (!user) throw new ApiProblem('signInRequired')
        const body = request.body
        if (!Buffer.isBuffer(body) || body.byteLength === 0) {
          throw new ApiProblem('invalidInput', { detail: 'Empty avatar body.' })
        }
        const saved = await persistNormalizedAvatar(
          body,
          request.headers[ATTACHMENT_FILENAME_HEADER],
          user,
          { kind: 'user', userId: user.id },
        )
        reply.header('Cache-Control', 'no-store')
        return reply.status(201).send({ avatar: saved.url })
      },
    )

    avatarScope.post<{ Params: { id: string }; Body: Buffer }>(
      `${GROUPS_PATH}/:id/avatar`,
      {
        config: routeAccess.authenticated(),
        schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
        bodyLimit: AVATAR_UPLOAD_MAX_BYTES,
        preParsing: async request => {
          const user = await authn.require(request, 'access:write')
          const reader = await loadReader(db, user.id)
          authorize(reader, 'group.write')
          authorizedAvatarUser.set(request, user)
        },
      },
      async (request, reply): Promise<UploadAvatarResponse> => {
        const user = authorizedAvatarUser.get(request)
        if (!user) throw new ApiProblem('signInRequired')
        const body = request.body
        if (!Buffer.isBuffer(body) || body.byteLength === 0) {
          throw new ApiProblem('invalidInput', { detail: 'Empty avatar body.' })
        }
        const saved = await persistNormalizedAvatar(
          body,
          request.headers[ATTACHMENT_FILENAME_HEADER],
          user,
          { kind: 'group', groupId: request.params.id },
        )
        reply.header('Cache-Control', 'no-store')
        return reply.status(201).send({ avatar: saved.url })
      },
    )
  })

  // Remove user's own avatar
  app.delete(
    AVATAR_ATTACHMENT_PATH,
    { config: routeAccess.authenticated() },
    async (request, reply) => {
      const user = await authn.require(request, 'attachments:write')
      const reader = await loadReader(db, user.id)
      authorize(reader, 'setting.write')
      const removedKey = await transaction(db, async client => {
        const prev = await client.query<{ id: string; storageKey: string }>(
          `SELECT a.id, a.storage_key AS "storageKey"
             FROM users u
             JOIN attachments a ON a.id = u.avatar_id
            WHERE u.id = $1`,
          [user.id],
        )
        await client.query('UPDATE users SET avatar_id = NULL WHERE id = $1', [user.id])
        if (prev.rows[0]) {
          await client.query('DELETE FROM attachments WHERE id = $1', [prev.rows[0].id])
          return prev.rows[0].storageKey
        }
        return null
      })
      if (removedKey) await storage.delete(removedKey).catch(() => undefined)
      reply.header('Cache-Control', 'no-store')
      return reply.status(204).send()
    },
  )

  // Remove group avatar
  app.delete<{ Params: { id: string } }>(
    `${GROUPS_PATH}/:id/avatar`,
    {
      config: routeAccess.authenticated(),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'access:write')
      const reader = await loadReader(db, user.id)
      authorize(reader, 'group.write')
      const removedKey = await transaction(db, async client => {
        const exists = await client.query<{ id: string; avatarId: string | null }>(
          'SELECT id, avatar_id AS "avatarId" FROM groups WHERE id = $1',
          [request.params.id],
        )
        if (!exists.rows[0]) throw new ApiProblem('notFound', { detail: 'Group not found.' })
        const prev = exists.rows[0].avatarId
          ? await client.query<{ id: string; storageKey: string }>(
              'SELECT id, storage_key AS "storageKey" FROM attachments WHERE id = $1',
              [exists.rows[0].avatarId],
            )
          : { rows: [] }
        await client.query('UPDATE groups SET avatar_id = NULL WHERE id = $1', [request.params.id])
        if (prev.rows[0]) {
          await client.query('DELETE FROM attachments WHERE id = $1', [prev.rows[0].id])
          return prev.rows[0].storageKey
        }
        return null
      })
      if (removedKey) await storage.delete(removedKey).catch(() => undefined)
      reply.header('Cache-Control', 'no-store')
      return reply.status(204).send()
    },
  )

  // List attachments belonging to a document
  app.get<{ Params: { id: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${DOCS_PATH}/:id/attachments`,
    {
      config: routeAccess.reader(),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply): Promise<{ attachments: AttachmentMetadata[] }> => {
      const user = await authn.reader(request, 'attachments:read')
      const reader = await loadReader(db, user?.id ?? null)
      const { rows: [doc] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
        `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
           FROM documents d
           JOIN spaces sp ON sp.id = d.space_id
          WHERE d.id = $1 AND d.trashed_at IS NULL`,
        [request.params.id],
      )
      if (!doc) throw new ApiProblem('documentNotFound')
      const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
      const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
      const share = await shares.resolveOptional(shareToken, {
        signedIn: user !== null,
        password: sharePassword,
        unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
        clientIp: request.ip,
      })
      const effective = withShareGrant(reader, share, doc)
      if (!can(effective.tree, effective.principal, 'doc.read', onDocument(doc), { ownerId: doc.ownerId })) {
        throw new ApiProblem('documentNotFound')
      }

      const { rows } = await db.query<{
        id: string
        kind: AttachmentKind
        filename: string
        mimeType: string
        sizeBytes: number | string
        documentId: string | null
        createdAt: Date
      }>(
        `SELECT id, kind, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
                document_id AS "documentId", created_at AS "createdAt"
           FROM attachments
          WHERE document_id = $1
          ORDER BY created_at DESC`,
        [doc.id],
      )
      reply.header('Cache-Control', 'no-store')
      return {
        attachments: rows.map(r => ({
          id: r.id,
          kind: r.kind,
          filename: r.filename,
          mimeType: resolveAttachmentMimeType(r.mimeType, r.filename),
          sizeBytes: Number(r.sizeBytes),
          documentId: r.documentId,
          createdAt: r.createdAt.toISOString(),
          url: attachmentUrl(r.id),
          downloadUrl: attachmentDownloadPath(r.id),
        })),
      }
    },
  )

  // Delete an attachment (requires doc.write for doc-bound attachments, or ownership + authoring cap for unattached)
  app.delete<{ Params: { id: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${ATTACHMENTS_PATH}/:id`,
    {
      config: routeAccess.reader(),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply) => {
      const user = await authn.reader(request, 'attachments:write')
      const reader = await loadReader(db, user?.id ?? null)

      const { rows: [row] } = await db.query<AttachmentRowWithDoc>(
        `SELECT a.id, a.owner_id AS "ownerId", a.document_id AS "documentId", a.kind,
                a.filename, a.mime_type AS "mimeType", a.size_bytes AS "sizeBytes",
                a.storage_key AS "storageKey", a.sha256, a.created_at AS "createdAt",
                d.space_id AS "docSpaceId", sp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
           FROM attachments a
           LEFT JOIN documents d ON d.id = a.document_id AND d.trashed_at IS NULL
           LEFT JOIN spaces sp ON sp.id = d.space_id
          WHERE a.id = $1`,
        [request.params.id],
      )
      if (!row || row.kind === 'avatar') throw new ApiProblem('attachmentNotFound')

      if (row.documentId !== null) {
        if (!row.docSpaceId || !row.docOwnerId) throw new ApiProblem('attachmentNotFound')
        const shareToken = request.query.shareToken ?? (request.headers['x-share-token'] as string | undefined)
        const sharePassword = request.query.sharePassword ?? (request.headers['x-share-password'] as string | undefined)
        const share = await shares.resolveOptional(shareToken, {
          signedIn: user !== null,
          password: sharePassword,
          unlockCookie: request.cookies[SHARE_UNLOCK_COOKIE],
          clientIp: request.ip,
        })
        const docTarget = { id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
        const effective = withShareGrant(reader, share, docTarget)
        if (!can(effective.tree, effective.principal, 'doc.read', onDocument(docTarget), { ownerId: row.docOwnerId })) {
          throw new ApiProblem('attachmentNotFound')
        }
        authorize(effective, 'doc.write', onDocument(docTarget), { ownerId: row.docOwnerId })
      } else {
        if (!user || reader.principal.userId !== row.ownerId || !canWriteAnyDocument(reader.principal)) {
          throw new ApiProblem('attachmentNotFound')
        }
      }

      await transaction(db, async client => {
        if (row.documentId !== null) {
          await client.query(
            'UPDATE documents SET cover_url = NULL WHERE id = $1 AND cover_url = $2',
            [row.documentId, attachmentUrl(row.id)],
          )
        }
        await client.query('DELETE FROM attachments WHERE id = $1', [row.id])
      })
      await storage.delete(row.storageKey).catch(() => undefined)
      reply.header('Cache-Control', 'no-store')
      return reply.status(204).send()
    },
  )

  // Safe attachment metadata endpoint (same strict RBAC + share token check as content download)
  app.get<{ Params: { id: string }; Querystring: { shareToken?: string; sharePassword?: string } }>(
    `${ATTACHMENTS_PATH}/:id/meta`,
    {
      config: routeAccess.reader(),
      schema: { params: { type: 'object', required: ['id'], properties: { id: uuid } } },
    },
    async (request, reply): Promise<AttachmentMetadata> => {
      const row = await loadAndAuthorizeAttachmentRead(request, request.params.id)
      const cacheControl = row.kind === 'avatar' ? 'private, max-age=86400, immutable' : 'private, no-cache'
      reply.header('Cache-Control', cacheControl)
      return {
        id: row.id,
        kind: row.kind,
        filename: row.filename,
        mimeType: resolveAttachmentMimeType(row.mimeType, row.filename),
        sizeBytes: Number(row.sizeBytes),
        documentId: row.documentId,
        createdAt: row.createdAt.toISOString(),
        url: attachmentUrl(row.id),
        downloadUrl: attachmentDownloadPath(row.id),
      }
    },
  )

  // Serve attachment bytes directly inline (or ?download=1) with per-MIME CSP, ETag/304, and byte ranges.
  // Extra query parameters beyond `download`/`shareToken`/`sharePassword` are allowed so interactive
  // HTML documents served as attachments can keep state in their URL (e.g. `?tab=charts`).
  app.get<{
    Params: { id: string }
    Querystring: { download?: string; shareToken?: string; sharePassword?: string; [key: string]: unknown }
  }>(
    `${ATTACHMENTS_PATH}/:id`,
    {
      config: routeAccess.reader(),
      schema: {
        params: { type: 'object', required: ['id'], properties: { id: uuid } },
      },
    },
    async (request, reply) => {
      const row = await loadAndAuthorizeAttachmentRead(request, request.params.id)
      const resolvedMime = resolveAttachmentMimeType(row.mimeType, row.filename)
      const csp = attachmentContentSecurityPolicy(resolvedMime)
      const etag = `"${row.sha256}"`
      const totalSize = Number(row.sizeBytes)
      // Avatars are org-directory visible and get a fresh UUID on every upload; document attachments
      // use `private, no-cache` so ETag/304 stays fast while revoked RBAC or deletions take effect immediately.
      const cacheControl = row.kind === 'avatar' ? 'private, max-age=86400, immutable' : 'private, no-cache'

      if (matchesIfNoneMatch(request.headers['if-none-match'], etag)) {
        return reply
          .header('Accept-Ranges', 'bytes')
          .header('Cache-Control', cacheControl)
          .header('Content-Security-Policy', csp)
          .header('ETag', etag)
          .status(304)
          .send()
      }

      const parsedRange = parseByteRange(request.headers.range, totalSize)
      if (parsedRange === 'unsatisfiable') {
        return reply
          .header('Accept-Ranges', 'bytes')
          .header('Cache-Control', cacheControl)
          .header('Content-Range', `bytes */${totalSize}`)
          .header('ETag', etag)
          .status(416)
          .send()
      }

      const abortController = new AbortController()
      const onClientClose = () => {
        if (!reply.raw.writableEnded) abortController.abort()
      }
      request.raw.on('close', onClientClose)

      let obj
      try {
        obj = await storage.get(row.storageKey, {
          signal: abortController.signal,
          ...(parsedRange ? { range: parsedRange } : {}),
        })
      } catch (err) {
        request.raw.off('close', onClientClose)
        if (err instanceof AttachmentStorageError) {
          throw new ApiProblem('internal', { message: 'Attachment storage is currently unavailable.' })
        }
        throw err
      }
      if (!obj) {
        request.raw.off('close', onClientClose)
        throw new ApiProblem('attachmentNotFound')
      }

      const disposition = request.query.download === '1' ? 'attachment' : 'inline'
      reply
        .header('X-Content-Type-Options', 'nosniff')
        .header('Accept-Ranges', 'bytes')
        .header('Cache-Control', cacheControl)
        .header('Content-Disposition', contentDisposition(disposition, row.filename))
        .header('Content-Security-Policy', csp)
        .header('ETag', etag)
        .type(attachmentContentTypeHeader(resolvedMime))

      if (obj.status === 206 && parsedRange) {
        reply
          .status(206)
          .header('Content-Range', obj.contentRange ?? `bytes ${parsedRange.start}-${parsedRange.end}/${totalSize}`)
          .header('Content-Length', String(obj.contentLength))
      } else {
        reply.header('Content-Length', String(obj.contentLength))
      }

      obj.stream.once('close', () => request.raw.off('close', onClientClose))
      return reply.send(obj.stream)
    },
  )
}
