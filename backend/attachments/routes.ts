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
import type { Capability } from '#shared/capabilities.ts'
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
import type { User } from '#shared/session.ts'
import type { TokenScope } from '#shared/tokens.ts'
import { loadDocTarget } from '../access/documentScope.ts'
import { withAccessLock } from '../access/lock.ts'
import { auditActor } from '../audit.ts'
import type { Client, Database } from '../db.ts'
import { transaction } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { can, GLOBAL, onDocument } from '../access/policy.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import { flagQuery, idParams, shareQuery, uuid } from '../schemas.ts'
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

/** Reports a storage outage as an internal error; rethrows anything else. */
function rethrowStorageError(err: unknown): never {
  if (err instanceof AttachmentStorageError) {
    throw new ApiProblem('internal', { message: 'Attachment storage is currently unavailable.' })
  }
  throw err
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
  requestedKind?: Exclude<AttachmentKind, 'avatar'>
  documentId: string
}

interface AttachmentRow {
  id: string
  documentId: string | null
  kind: AttachmentKind
  filename: string
  mimeType: string
  sizeBytes: number | string
  createdAt: Date
}

interface AttachmentRowWithDoc extends AttachmentRow {
  avatarUserId: string | null
  avatarGroupId: string | null
  managerIds: string[]
  storageKey: string
  sha256: string
  docSpaceId: string | null
  docOrgNodeId: string | null
  docOwnerId: string | null
}

function metadataOf(row: AttachmentRow): AttachmentMetadata {
  return {
    id: row.id,
    kind: row.kind,
    filename: row.filename,
    mimeType: row.mimeType,
    sizeBytes: Number(row.sizeBytes),
    documentId: row.documentId,
    createdAt: row.createdAt.toISOString(),
    url: attachmentUrl(row.id),
    downloadUrl: attachmentDownloadPath(row.id),
  }
}

/** Whose avatar a route changes: the signed-in user's own, or a group's. */
interface AvatarOwner {
  kind: 'user' | 'group'
  id: string
}

const AVATAR_OWNER_TABLES = { user: 'users', group: 'groups' } as const

interface AvatarRoute {
  url: string
  params?: typeof idParams
  tokenScope: TokenScope
  capability: Capability
  owner: (request: FastifyRequest, user: User) => AvatarOwner
}

/** The avatar routes, each uploading (POST) and removing (DELETE): who may change the avatar, and whose it is. */
const AVATAR_ROUTES: readonly AvatarRoute[] = [
  {
    url: AVATAR_ATTACHMENT_PATH,
    tokenScope: 'attachments:write',
    capability: 'setting.write',
    owner: (_request, user) => ({ kind: 'user', id: user.id }),
  },
  {
    url: `${GROUPS_PATH}/:id/avatar`,
    params: idParams,
    tokenScope: 'access:write',
    capability: 'group.write',
    owner: request => ({ kind: 'group', id: (request.params as { id: string }).id }),
  },
]

/**
 * Points `owner`'s avatar at `avatarId` (null clears it) and deletes the attachment row it replaces.
 * Returns the storage key of the replaced file, for the caller to delete after the transaction.
 */
async function replaceAvatar(client: Client, owner: AvatarOwner, avatarId: string | null): Promise<string | null> {
  const table = AVATAR_OWNER_TABLES[owner.kind]
  const { rows: [row] } = await client.query<{ previousId: string | null }>(
    `SELECT avatar_id AS "previousId" FROM ${table} WHERE id = $1`,
    [owner.id],
  )
  if (!row) throw new ApiProblem('notFound', { detail: owner.kind === 'group' ? 'Group not found.' : 'User not found.' })
  await client.query(`UPDATE ${table} SET avatar_id = $2 WHERE id = $1`, [owner.id, avatarId])
  if (!row.previousId) return null
  const { rows: [previous] } = await client.query<{ storageKey: string }>(
    'DELETE FROM attachments WHERE id = $1 RETURNING storage_key AS "storageKey"',
    [row.previousId],
  )
  return previous?.storageKey ?? null
}

export function attachmentRoutes(
  app: FastifyInstance,
  {
    db,
    authn,
    shares,
    storage,
  }: {
    db: Database
    authn: Authentication
    shares: ShareRepository
    storage: AttachmentStorage
  },
) {
  const authorizedUploads = new WeakMap<FastifyRequest, AuthorizedUpload>()

  async function loadAttachment(
    request: FastifyRequest,
    attachmentId: string,
    write = false,
    client: Client = db,
  ): Promise<AttachmentRowWithDoc> {
    const user = await authn.reader(request, write ? 'attachments:write' : 'attachments:read')
    const reader = await loadReader(client, user?.id ?? null)

    const { rows: [row] } = await client.query<AttachmentRowWithDoc>(
      `SELECT a.id, u.id AS "avatarUserId", g.id AS "avatarGroupId", a.document_id AS "documentId", a.kind,
              ARRAY(SELECT user_id FROM group_managers WHERE group_id = g.id) AS "managerIds",
              a.filename, a.mime_type AS "mimeType", a.size_bytes AS "sizeBytes",
              a.storage_key AS "storageKey", a.sha256, a.created_at AS "createdAt",
              d.space_id AS "docSpaceId", sp.org_node_id AS "docOrgNodeId", d.owner_id AS "docOwnerId"
         FROM attachments a
         LEFT JOIN users u ON u.avatar_id = a.id
         LEFT JOIN groups g ON g.avatar_id = a.id
         LEFT JOIN documents d ON d.id = a.document_id AND d.trashed_at IS NULL
         LEFT JOIN spaces sp ON sp.id = d.space_id
        WHERE a.id = $1`,
      [attachmentId],
    )
    if (!row) throw new ApiProblem('attachmentNotFound')

    // Every attachment read goes strictly through policy.ts — never serves private files unauthenticated.
    if (row.documentId !== null) {
      if (!row.docSpaceId || !row.docOwnerId) throw new ApiProblem('attachmentNotFound')
      const share = await shares.forRequest(request, user !== null)
      const docTarget = { id: row.documentId, spaceId: row.docSpaceId, orgNodeId: row.docOrgNodeId }
      const effective = withShareGrant(reader, share, docTarget)
      if (!can(effective.tree, effective.principal, 'doc.read', onDocument(docTarget), { ownerId: row.docOwnerId })) {
        throw new ApiProblem('attachmentNotFound')
      }
      if (write) authorize(effective, 'doc.write', onDocument(docTarget), { ownerId: row.docOwnerId })
    } else {
      if (write) throw new ApiProblem('attachmentNotFound')
      const maySeeAvatar = row.avatarUserId
        ? can(reader.tree, reader.principal, 'people.read', GLOBAL)
          || can(reader.tree, reader.principal, 'user.read', GLOBAL)
          || (reader.principal.userId === row.avatarUserId && can(reader.tree, reader.principal, 'setting.read', GLOBAL))
        : row.avatarGroupId && can(reader.tree, reader.principal, 'group.read', GLOBAL, { managerIds: row.managerIds })
      if (!maySeeAvatar) throw new ApiProblem('attachmentNotFound')
    }
    return row
  }

  /** Stores `body` as `owner`'s avatar, normalized to a square WebP, and deletes the avatar it replaces. */
  async function persistNormalizedAvatar(
    body: Buffer,
    rawFilename: string | string[] | undefined,
    owner: AvatarOwner,
  ): Promise<string> {
    const webp = await normalizeAvatarImage(body)
    const filename = webpFilenameOf(rawFilename, 'avatar')
    const id = randomUUID()
    const sha256 = createHash('sha256').update(webp).digest('hex')
    const storageKey = storagePathFor(id, '.webp')

    await storage.put(storageKey, webp, { contentType: 'image/webp', sha256 }).catch(rethrowStorageError)

    let supersededKey: string | null
    try {
      supersededKey = await transaction(db, async client => {
        await client.query(
          `INSERT INTO attachments (id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
           VALUES ($1, NULL, 'avatar', $2, 'image/webp', $3, $4, $5)`,
          [id, filename, webp.byteLength, storageKey, sha256],
        )
        return replaceAvatar(client, owner, id)
      })
    } catch (err) {
      await storage.delete(storageKey).catch(() => undefined)
      throw err
    }

    if (supersededKey) {
      await storage.delete(supersededKey).catch(() => undefined)
    }

    return attachmentUrl(id)
  }

  async function authorizeDocumentFiles(request: FastifyRequest, documentId: string, write: boolean, client: Client = db) {
    const user = await authn.reader(request, write ? 'attachments:write' : 'attachments:read')
    const share = await shares.forRequest(request, user !== null)
    if (write && !user && !share) throw new ApiProblem('signInRequired')
    const reader = await loadReader(client, user?.id ?? null)
    const doc = await loadDocTarget(client, documentId)
    if (!doc) throw new ApiProblem('documentNotFound')
    const effective = withShareGrant(reader, share, doc)
    if (!can(effective.tree, effective.principal, 'doc.read', onDocument(doc), { ownerId: doc.ownerId })) {
      throw new ApiProblem('documentNotFound')
    }
    if (write) authorize(effective, 'doc.write', onDocument(doc), { ownerId: doc.ownerId })
  }

  // Streaming upload scope for arbitrary attachment types (images, videos, HTML, PDFs, code, archives up to 500 MB).
  app.register(async streamScope => {
    streamScope.removeAllContentTypeParsers()
    streamScope.addContentTypeParser('*', (_req, payload, done) => {
      done(null, payload)
    })

    // Authorize and enforce declared Content-Length BEFORE spooling bytes to temp storage.
    streamScope.addHook('preParsing', async request => {
      const { kind: requestedKind, documentId } = request.query as {
        kind?: AuthorizedUpload['requestedKind']
        documentId?: string
      }
      if (requestedKind !== undefined && !['image', 'video', 'file'].includes(requestedKind)) {
        throw new ApiProblem('invalidInput', { detail: 'Invalid attachment kind.' })
      }
      if (typeof documentId !== 'string' || !isUuid(documentId)) {
        throw new ApiProblem('invalidInput', { detail: 'A documentId is required.' })
      }
      await authorizeDocumentFiles(request, documentId, true)

      const claimedMime = normalizeMimeType(request.headers['content-type'])
      const maxBytes =
        requestedKind === 'image' || (requestedKind !== 'file' && requestedKind !== 'video' && SAFE_INLINE_IMAGES.has(claimedMime))
          ? ATTACHMENT_IMAGE_MAX_BYTES
          : ATTACHMENT_MAX_BYTES
      const declaredBytes = parseContentLength(request.headers['content-length'])
      if (declaredBytes !== undefined && declaredBytes > maxBytes) {
        throw new ApiProblem('payloadTooLarge')
      }

      authorizedUploads.set(request, { requestedKind, documentId })
    })

    streamScope.post<{
      Body: Readable
      Querystring: { kind?: AuthorizedUpload['requestedKind']; documentId: string; shareRef?: string }
    }>(
      ATTACHMENTS_PATH,
      {
        config: routeAccess.reader(),
        schema: {
          querystring: {
            type: 'object',
            additionalProperties: false,
            required: ['documentId'],
            properties: {
              kind: { type: 'string', enum: ['image', 'video', 'file'] },
              documentId: uuid,
              shareRef: uuid,
            },
          },
        },
      },
      async (request, reply): Promise<UploadedAttachment> => {
        const authCtx = authorizedUploads.get(request)
        if (!authCtx) throw new ApiProblem('signInRequired')
        const { requestedKind, documentId } = authCtx
        const payload = request.body
        if (!(payload instanceof Readable)) {
          throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
        }

        const claimedMime = normalizeMimeType(request.headers['content-type'])
        const treatAsImage = requestedKind === 'image'
          || (requestedKind !== 'file' && requestedKind !== 'video' && SAFE_INLINE_IMAGES.has(claimedMime))
        const maxBytes = treatAsImage ? ATTACHMENT_IMAGE_MAX_BYTES : ATTACHMENT_MAX_BYTES

        const id = randomUUID()
        const tmpPath = join(tmpdir(), `folio-upload-${id}.tmp`)

        try {
          const { sizeBytes, sha256 } = await spoolUploadToTempFile(payload, maxBytes, tmpPath)
          if (sizeBytes === 0) {
            throw new ApiProblem('invalidInput', { detail: 'Empty attachment body.' })
          }

          let kind: AttachmentKind
          let mimeType: string
          let ext: string
          let filename: string
          let imageBuffer: Buffer | undefined

          if (treatAsImage) {
            imageBuffer = await readFile(tmpPath)
            const verified = await verifyRasterImage(imageBuffer)
            kind = 'image'
            mimeType = verified.mime
            ext = verified.ext
            filename = sanitizeFilename(request.headers[ATTACHMENT_FILENAME_HEADER], `image${verified.ext}`)
          } else {
            filename = sanitizeFilename(request.headers[ATTACHMENT_FILENAME_HEADER], 'attachment')
            mimeType = resolveAttachmentMimeType(request.headers['content-type'], filename)
            kind = isPlayableVideoAttachment(mimeType, filename) ? 'video' : 'file'
            ext = safeExtensionOf(filename)
          }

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
            rethrowStorageError(err)
          } finally {
            reply.raw.off('close', onReplyClose)
          }

          try {
            await withAccessLock(db, await auditActor(authn, request), async client => {
              await authorizeDocumentFiles(request, documentId, true, client)
              await client.query(
                `INSERT INTO attachments (id, document_id, kind, filename, mime_type, size_bytes, storage_key, sha256)
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                [id, documentId, kind, filename, mimeType, sizeBytes, storageKey, sha256],
              )
            })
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

  async function authorizeAvatarChange(request: FastifyRequest, route: AvatarRoute): Promise<User> {
    const user = await authn.require(request, route.tokenScope)
    authorize(await loadReader(db, user.id), route.capability)
    return user
  }

  // Buffered avatar upload scope (<= 5 MB for sharp normalization to 512x512 WebP).
  app.register(async avatarScope => {
    const authorizedAvatarUser = new WeakMap<FastifyRequest, User>()
    avatarScope.removeAllContentTypeParsers()
    avatarScope.addContentTypeParser('*', { parseAs: 'buffer', bodyLimit: AVATAR_UPLOAD_MAX_BYTES }, (_req, body, done) => {
      done(null, body)
    })

    for (const route of AVATAR_ROUTES) {
      avatarScope.post<{ Body: Buffer }>(
        route.url,
        {
          config: routeAccess.authenticated(),
          ...(route.params && { schema: { params: route.params } }),
          bodyLimit: AVATAR_UPLOAD_MAX_BYTES,
          preParsing: async request => {
            authorizedAvatarUser.set(request, await authorizeAvatarChange(request, route))
          },
        },
        async (request, reply): Promise<UploadAvatarResponse> => {
          const user = authorizedAvatarUser.get(request)
          if (!user) throw new ApiProblem('signInRequired')
          const body = request.body
          if (!Buffer.isBuffer(body) || body.byteLength === 0) {
            throw new ApiProblem('invalidInput', { detail: 'Empty avatar body.' })
          }
          const avatar = await persistNormalizedAvatar(body, request.headers[ATTACHMENT_FILENAME_HEADER], route.owner(request, user))
          reply.header('Cache-Control', 'no-store')
          return reply.status(201).send({ avatar })
        },
      )
    }
  })

  for (const route of AVATAR_ROUTES) {
    app.delete(
      route.url,
      {
        config: routeAccess.authenticated(),
        ...(route.params && { schema: { params: route.params } }),
      },
      async (request, reply) => {
        const user = await authorizeAvatarChange(request, route)
        const removedKey = await transaction(db, client => replaceAvatar(client, route.owner(request, user), null))
        if (removedKey) await storage.delete(removedKey).catch(() => undefined)
        reply.header('Cache-Control', 'no-store')
        return reply.status(204).send()
      },
    )
  }

  // List attachments belonging to a document
  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${DOCS_PATH}/:id/attachments`,
    {
      config: routeAccess.reader(),
      schema: { params: idParams, querystring: shareQuery },
    },
    async (request, reply): Promise<{ attachments: AttachmentMetadata[] }> => {
      await authorizeDocumentFiles(request, request.params.id, false)
      const { rows } = await db.query<AttachmentRow>(
        `SELECT id, kind, filename, mime_type AS "mimeType", size_bytes AS "sizeBytes",
                document_id AS "documentId", created_at AS "createdAt"
           FROM attachments
          WHERE document_id = $1
          ORDER BY created_at DESC`,
        [request.params.id],
      )
      reply.header('Cache-Control', 'no-store')
      return { attachments: rows.map(metadataOf) }
    },
  )

  // Only the owning document controls a file's lifecycle.
  app.delete<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${ATTACHMENTS_PATH}/:id`,
    {
      config: routeAccess.reader(),
      schema: { params: idParams, querystring: shareQuery },
    },
    async (request, reply) => {
      const key = await withAccessLock(db, await auditActor(authn, request), async client => {
        const row = await loadAttachment(request, request.params.id, true, client)
        await client.query(
          'UPDATE documents SET cover_url = NULL WHERE id = $1 AND cover_url = $2',
          [row.documentId, attachmentUrl(row.id)],
        )
        await client.query('DELETE FROM attachments WHERE id = $1', [row.id])
        return row.storageKey
      })
      await storage.delete(key).catch(() => undefined)
      reply.header('Cache-Control', 'no-store')
      return reply.status(204).send()
    },
  )

  // Safe attachment metadata endpoint (same strict RBAC + share session check as content download)
  app.get<{ Params: { id: string }; Querystring: { shareRef?: string } }>(
    `${ATTACHMENTS_PATH}/:id/meta`,
    {
      config: routeAccess.reader(),
      schema: { params: idParams, querystring: shareQuery },
    },
    async (request, reply): Promise<AttachmentMetadata> => {
      const row = await loadAttachment(request, request.params.id)
      const cacheControl = row.kind === 'avatar' ? 'private, max-age=86400, immutable' : 'private, no-cache'
      reply.header('Cache-Control', cacheControl)
      return metadataOf(row)
    },
  )

  // Serve attachment bytes directly inline (or ?download=1) with per-MIME CSP, ETag/304, and byte ranges.
  // Extra query parameters beyond `download`/`shareRef` are allowed so interactive
  // HTML documents served as attachments can keep state in their URL (e.g. `?tab=charts`).
  app.get<{
    Params: { id: string }
    Querystring: { download?: '1'; shareRef?: string; [key: string]: unknown }
  }>(
    `${ATTACHMENTS_PATH}/:id`,
    {
      config: routeAccess.reader(),
      schema: {
        params: idParams,
        querystring: { type: 'object', properties: { download: flagQuery, shareRef: uuid } },
      },
    },
    async (request, reply) => {
      const row = await loadAttachment(request, request.params.id)
      const csp = attachmentContentSecurityPolicy(row.mimeType)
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
        rethrowStorageError(err)
      }
      if (!obj) {
        request.raw.off('close', onClientClose)
        throw new ApiProblem('attachmentNotFound')
      }

      const disposition = request.query.download === '1' ? 'attachment' : 'inline'
      reply
        .header('Accept-Ranges', 'bytes')
        .header('Cache-Control', cacheControl)
        .header('Content-Disposition', contentDisposition(disposition, row.filename))
        .header('Content-Security-Policy', csp)
        .header('ETag', etag)
        .type(attachmentContentTypeHeader(row.mimeType))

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
