import { randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import {
  DOCS_PATH,
  INVITATIONS_PATH,
  PENDING_INVITATIONS_PATH,
  PUBLICATIONS_PATH,
  SHARES_RESOLVE_PATH,
  SHARING_ROLES,
  type CreateShareLinkRequest,
  type SharingDetails,
  type SharingRole,
  type SharingScope,
} from '#shared/documents.ts'
import { MANAGED_DOCUMENTS_PATH } from '#shared/drive.ts'
import { checkDocumentGrant, readablePage, scopedPages } from '../access/documentScope.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import { can, onDocument, sharingRole } from '../access/policy.ts'
import { bindSystemRole, systemRoleId } from '../access/roles.ts'
import type { AccessService } from '../access/service.ts'
import { auditActor, writeAudit } from '../audit.ts'
import { cookieOptions, type Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import type { Database } from '../db.ts'
import type { DocumentRepository } from '../documents/repository.ts'
import { ApiProblem } from '../errors.ts'
import { emailAddress, type Mailer } from '../mail.ts'
import { filled, idParams, linkToken, nullableText, optionalText, sharingFields, uuid } from '../schemas.ts'
import { hashToken } from '../tokens/secret.ts'
import { documentInvitations, pendingInvitations } from './invitations.ts'
import { managedDocuments } from './managed.ts'
import type { ShareRepository } from './repository.ts'

/** Share links, publication, email invitations and the documents a person manages. */
export function sharingRoutes(app: FastifyInstance, {
  db, docs, shares, service, authn, mailer, site, secure,
}: {
  db: Database
  docs: DocumentRepository
  shares: ShareRepository
  service: AccessService
  authn: Authentication
  /** Present when mail is configured. Invitations need it. */
  mailer?: Mailer
  site: string
  secure: boolean
}) {
  const fullSession = routeAccess.session()
  const shareCookieOpts = cookieOptions(secure)

  // Share links
  app.get<{ Params: { id: string } }>(
    `${DOCS_PATH}/:id/shares`,
    { config: routeAccess.authenticated(), schema: { params: idParams } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'shares:read')
      return { links: await shares.listForDocument(user.id, request.params.id) }
    },
  )

  app.post<{ Params: { id: string }; Body: CreateShareLinkRequest }>(
    `${DOCS_PATH}/:id/shares`,
    {
      config: routeAccess.authenticated(),
      schema: {
        params: idParams,
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['role', 'accessScope'],
          properties: {
            ...sharingFields,
            role: { type: 'string', enum: [...SHARING_ROLES] },
            accessScope: { type: 'string', enum: ['anyone', 'signed_in'] },
            password: nullableText(128),
            allowExport: { type: 'boolean' },
            expiresInDays: { anyOf: [{ type: 'null' }, { type: 'integer', minimum: 1, maximum: 365 }] },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'shares:write')
      return reply.status(201).send(
        await shares.createForDocument(user.id, request.params.id, request.body, site, await auditActor(authn, request)),
      )
    },
  )

  app.delete<{ Params: { id: string; shareId: string } }>(
    `${DOCS_PATH}/:id/shares/:shareId`,
    { config: routeAccess.authenticated(), schema: { params: { type: 'object', required: ['id', 'shareId'], properties: { id: uuid, shareId: uuid } } } },
    async (request, reply) => {
      const user = await authn.require(request, 'shares:write')
      await shares.revoke(user.id, request.params.id, request.params.shareId, await auditActor(authn, request))
      return reply.status(204).send()
    },
  )

  app.post<{ Body: { token: string; password?: string; pageId?: string } }>(
    SHARES_RESOLVE_PATH,
    {
      config: routeAccess.reader(),
      schema: {
        body: { type: 'object', required: ['token'], additionalProperties: false,
          properties: { token: filled(120), password: optionalText(128), pageId: uuid } },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.reader(request, 'docs:read')
      const { grant, cookie } = await shares.open(request.body.token, {
        signedIn: user !== null, password: request.body.password, cookies: request.cookies, clientIp: request.ip,
      })
      const id = request.body.pageId ?? grant.documentId
      if (!grant.coveredIds.has(id)) throw new ApiProblem('documentNotFound')
      const doc = await docs.get(user?.id ?? null, id, grant)
      const guest = await loadReader(db, null)
      const pages = grant.coveredIds.size === 1
        ? [{ id: doc.id, title: doc.title, parentId: null }]
        : (await scopedPages(db, grant.documentId, { reach: 'subtree' }))
          .filter(p => grant.coveredIds.has(p.id) && readablePage(withShareGrant(guest, grant, p), p))
          .map(p => ({ id: p.id, title: p.title, parentId: p.id === grant.documentId ? null : p.parentId }))
      if (cookie) reply.setCookie(cookie.name, cookie.value, { ...shareCookieOpts, expires: grant.expiresAt })
      return { grant: { id: grant.id, role: grant.role, allowExport: grant.allowExport }, pages, document: doc }
    },
  )

  // A published tree has an anonymous reader just like any other request. Bound
  // navigation to the public binding rooted here, even when the visitor is staff.
  app.get<{ Params: { id: string }; Querystring: { pageId?: string } }>(
    `${PUBLICATIONS_PATH}/:id`,
    { config: routeAccess.reader(), schema: {
      params: idParams,
      querystring: { type: 'object', additionalProperties: false, properties: { pageId: uuid } },
    } },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const reader = await loadReader(db, null)
      const root = request.params.id
      reader.principal = { ...reader.principal, bindings: reader.principal.bindings.filter(b =>
        b.via.type === 'anyone' && b.place.kind === 'document' && b.place.documentId === root,
      ) }
      if (!reader.principal.bindings.length) throw new ApiProblem('documentNotFound')
      const visible = (await scopedPages(db, root, { reach: 'subtree' })).filter(page => readablePage(reader, page))
      const id = request.query.pageId ?? root
      if (!visible.some(p => p.id === root) || !visible.some(p => p.id === id)) throw new ApiProblem('documentNotFound')
      const doc = await docs.get(null, id)
      return {
        pages: visible.map(p => ({ id: p.id, title: p.title, parentId: p.id === root ? null : p.parentId })),
        document: { id, title: doc.title, markdown: doc.markdown, coverUrl: doc.coverUrl, updatedAt: doc.updatedAt },
      }
    },
  )

  // Sharing details for the share dialog
  app.get<{ Params: { id: string } }>(`${DOCS_PATH}/:id/sharing`, {
    config: routeAccess.authenticated(), schema: { params: idParams },
  }, async (request, reply): Promise<SharingDetails> => {
    const user = await authn.require(request, 'shares:read')
    const reader = await loadReader(db, user.id)
    const root = request.params.id
    const [page] = await scopedPages(db, root, {})
    if (!page) throw new ApiProblem('documentNotFound')
    const manage = can(reader.tree, reader.principal, 'doc-binding.write', onDocument(page), { ownerId: page.ownerId })
    if (!manage && !can(reader.tree, reader.principal, 'doc.share', onDocument(page), { ownerId: page.ownerId })) {
      throw new ApiProblem('forbidden')
    }
    const pages = (await scopedPages(db, root, { reach: 'subtree' })).filter(p => readablePage(reader, p))
    const ids = new Set(pages.map(p => p.id))
    reply.header('Cache-Control', 'no-store')
    return {
      pages: pages.map(p => ({ id: p.id, title: p.title, parentId: ids.has(p.parentId ?? '') ? p.parentId : null })),
      invitations: manage ? await documentInvitations(db, root) : [],
      mailEnabled: Boolean(mailer),
    }
  })

  app.post<{ Params: { id: string }; Body: SharingScope }>(`${DOCS_PATH}/:id/publish`, {
    config: fullSession,
    schema: { params: idParams, body: { type: 'object', additionalProperties: false, properties: sharingFields } },
  }, async request => {
    const { user } = await authn.requireSession(request)
    return service.createBinding(user.id, {
      subject: { type: 'anyone' }, roleId: await systemRoleId(db, sharingRole('viewer').name),
      scope: { kind: 'document', documentId: request.params.id, ...request.body },
    }, await auditActor(authn, request))
  })

  // Email invitations
  app.post<{ Params: { id: string }; Body: SharingScope & { role: SharingRole; email: string } }>(
    `${DOCS_PATH}/:id/invitations`, {
      config: fullSession,
      schema: { params: idParams, body: { type: 'object', additionalProperties: false, required: ['email', 'role'],
        properties: { ...sharingFields, email: filled(200), role: { type: 'string', enum: [...SHARING_ROLES] } } } },
    }, async (request, reply) => {
      if (!mailer) throw new ApiProblem('conflict', { detail: 'Email delivery is unavailable.' })
      const { user } = await authn.requireSession(request)
      const actor = await auditActor(authn, request)
      // Invitations store the address trimmed and lowercased, and match it against lower(users.email).
      const email = request.body.email.trim().toLowerCase()
      if (!emailAddress.safeParse(email).success || user.email?.toLowerCase() === email) {
        throw new ApiProblem('invalidInput', { detail: 'Enter another person’s email address.' })
      }
      const root = request.params.id
      const { reach = 'self', excludedIds = [], role } = request.body
      const token = randomBytes(32).toString('base64url')
      const invitation = await withAccessLock(db, actor, async client => {
        const reader = await loadReader(client, user.id)
        await checkDocumentGrant(client, reader, root, request.body, 'doc-binding.write', sharingRole(role).permissions)
        const budget = await client.query(
          `SELECT 1 WHERE (SELECT count(*) FROM document_invitations WHERE invited_by = $1 AND created_at > now() - interval '1 hour') >= 30
            OR (SELECT count(*) FROM document_invitations WHERE email = $2 AND created_at > now() - interval '1 hour') >= 5`,
          [user.id, email],
        )
        if (budget.rowCount) throw new ApiProblem('conflict', { detail: 'Invitation limit reached. Try again later.' })
        await client.query(`UPDATE document_invitations SET closed_at = now()
          WHERE document_id = $1 AND email = $2 AND closed_at IS NULL
            AND (expires_at <= now() OR (sent_at IS NULL AND created_at < now() - interval '10 minutes'))`, [root, email])
        const { rows: [row] } = await client.query<{ id: string }>(
          `INSERT INTO document_invitations (document_id,email,invited_by,role,document_reach,excluded_ids,token_hash)
           VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING RETURNING id`,
          [root, email, user.id, role, reach, excludedIds, hashToken(token)],
        )
        if (!row) throw new ApiProblem('conflict', { detail: 'This address already has a pending invitation.' })
        await writeAudit(client, actor, {
          action: 'document.invite', targetType: 'Invitation', targetId: row.id, after: { root, role, reach, excludedIds },
        })
        return row
      })
      const url = `${site}/invitations#${token}`
      const info = 'You have been invited to a Folio document. Sign in or create an account with this address to review the invitation within seven days.'
      try {
        await mailer({ to: email, subject: 'Folio document invitation', text: `${info}\n\n${url}`,
          html: `<p>${info}</p><p><a href="${url}">Review invitation</a></p>` })
      } catch {
        await withAccessLock(db, actor, client =>
          client.query('UPDATE document_invitations SET closed_at = now() WHERE id = $1', [invitation.id]))
        throw new ApiProblem('conflict', { detail: 'Folio could not send the invitation. Try again later.' })
      }
      await withAccessLock(db, actor, client =>
        client.query('UPDATE document_invitations SET sent_at = now() WHERE id = $1', [invitation.id]))
      return reply.code(201).send(invitation)
    },
  )

  app.delete<{ Params: { id: string } }>(`${INVITATIONS_PATH}/:id`, {
    config: fullSession, schema: { params: idParams },
  }, async (request, reply) => {
    const { user } = await authn.requireSession(request)
    const actor = await auditActor(authn, request)
    await withAccessLock(db, actor, async client => {
      const { rows: [row] } = await client.query<{ documentId: string }>(
        'UPDATE document_invitations SET closed_at = now() WHERE id = $1 AND closed_at IS NULL RETURNING document_id AS "documentId"',
        [request.params.id],
      )
      if (!row) throw new ApiProblem('notFound')
      await checkDocumentGrant(client, await loadReader(client, user.id), row.documentId, {}, 'doc-binding.write', [])
      await writeAudit(client, actor, {
        action: 'document.cancel_invite', targetType: 'Invitation', targetId: request.params.id,
      })
    })
    return reply.code(204).send()
  })

  const proofBody = { type: 'object', additionalProperties: false, properties: { token: linkToken } }
  app.post<{ Body: { token?: string } }>(PENDING_INVITATIONS_PATH, {
    config: fullSession, schema: { body: proofBody },
  }, async (request, reply) => {
    const { user } = await authn.requireSession(request)
    reply.header('Cache-Control', 'no-store')
    return { invitations: await pendingInvitations(db, user.id, request.body.token) }
  })

  app.post<{ Params: { id: string }; Body: { token?: string } }>(`${INVITATIONS_PATH}/:id/accept`, {
    config: fullSession, schema: { params: idParams, body: proofBody },
  }, async request => {
    const { user } = await authn.requireSession(request)
    const actor = await auditActor(authn, request)
    return withAccessLock(db, actor, async client => {
      const [row] = await pendingInvitations(client, user.id, request.body.token, request.params.id)
      if (!row) throw new ApiProblem('notFound', { detail: 'Invitation expired, canceled or intended for another account.' })
      const role = sharingRole(row.role)
      await checkDocumentGrant(client, await loadReader(client, row.invitedBy), row.documentId, row, 'doc-binding.write', role.permissions)
      await bindSystemRole(client, { type: 'user', id: user.id }, role.name, {
        kind: 'document', documentId: row.documentId, reach: row.reach, excludedIds: row.excludedIds,
      })
      await client.query('UPDATE document_invitations SET closed_at = now(), accepted_by = $2 WHERE id = $1', [row.id, user.id])
      await writeAudit(client, actor, {
        action: 'document.accept_invite', targetType: 'Invitation', targetId: row.id,
        after: { documentId: row.documentId, role: role.name, invitedBy: row.invitedBy },
      })
      return { documentId: row.documentId }
    })
  })

  app.get(MANAGED_DOCUMENTS_PATH, { config: fullSession }, async (request, reply) => {
    const { user } = await authn.requireSession(request)
    reply.header('Cache-Control', 'no-store')
    return { documents: await managedDocuments(db, user.id) }
  })
}
