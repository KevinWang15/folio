import { MANAGED_DOCUMENTS_PATH } from '#shared/drive.ts'
import { managedDocuments } from './managed.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance } from 'fastify'
import { SHARING_ROLES, type DocumentInvitation, type SharingRole, type SharingScope } from '#shared/documents.ts'
import { checkDocumentGrant, readablePage, scopedPages } from '../access/documentScope.ts'
import { loadReader } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import { can, onDocument, sharingRole } from '../access/policy.ts'
import { bindSystemRole, systemRoleId } from '../access/roles.ts'
import type { AccessService } from '../access/service.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { emailAddress, type SignupMailer } from '../auth/mail.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import type { Client, Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { filled, sharingFields, uuid } from '../schemas.ts'

const hash = (value: string) => createHash('sha256').update(value).digest()
const params = { type: 'object', required: ['id'], properties: { id: uuid } }
const proof = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' }
const fullSession = routeAccess.session()
const columns = `i.id, i.email, i.role, i.document_reach AS reach, i.excluded_ids AS "excludedIds",
                 i.expires_at AS "expiresAt", i.document_id AS "documentId", i.invited_by AS "invitedBy"`

// The verified account can find its invitations after signup on another device.
// For a pre-provisioned account, require the emailed proof AND a matching address.
async function pending(client: Client, userId: string, token?: string, id?: string) {
  const { rows } = await client.query<DocumentInvitation & { documentId: string; invitedBy: string; inviter: string; title: string }>(
    `SELECT ${columns}, inviter.name AS inviter, d.title
       FROM document_invitations i JOIN documents d ON d.id = i.document_id
       JOIN users inviter ON inviter.id = i.invited_by JOIN users recipient ON recipient.id = $1
      WHERE i.email = lower(trim(recipient.email)) AND i.closed_at IS NULL AND i.expires_at > now()
        AND i.sent_at IS NOT NULL AND d.trashed_at IS NULL AND inviter.disabled_at IS NULL
        AND (recipient.email_verified_at IS NOT NULL OR i.token_hash = $2)
        AND ($3::uuid IS NULL OR i.id = $3) ORDER BY i.created_at DESC`,
    [userId, token ? hash(token) : null, id ?? null],
  )
  return rows
}

export function sharingRoutes(app: FastifyInstance, options: {
  db: Database
  service: AccessService
  authn: Authentication
  send?: SignupMailer
  site: string
}) {
  const { db, service, authn, send, site } = options

  app.get(MANAGED_DOCUMENTS_PATH, { config: fullSession }, async (request, reply) => {
    const { user } = await authn.requireSession(request)
    reply.header('Cache-Control', 'no-store')
    return { documents: await managedDocuments(db, user.id) }
  })

  app.get<{ Params: { id: string } }>('/api/docs/:id/sharing', {
    config: routeAccess.authenticated(), schema: { params },
  }, async (request, reply) => {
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
    const invitations = manage ? (await db.query(
      `SELECT ${columns} FROM document_invitations i WHERE document_id = $1 AND closed_at IS NULL AND expires_at > now()`, [root],
    )).rows : []
    reply.header('Cache-Control', 'no-store')
    return { pages: pages.map(p => ({ id: p.id, title: p.title, parentId: ids.has(p.parentId ?? '') ? p.parentId : null })),
      invitations, mailEnabled: Boolean(send) }
  })

  app.post<{ Params: { id: string }; Body: SharingScope }>('/api/docs/:id/publish', {
    config: fullSession,
    schema: { params, body: { type: 'object', additionalProperties: false, properties: sharingFields } },
  }, async request => {
    const { user, impersonator } = await authn.requireSession(request)
    return service.createBinding(user.id, {
      subject: { type: 'anyone' }, roleId: await systemRoleId(db, sharingRole('viewer').name),
      scope: { kind: 'document', documentId: request.params.id, ...request.body },
    }, actorFromRequest(request, user.id, impersonator?.id))
  })

  app.post<{ Params: { id: string }; Body: SharingScope & { role: SharingRole; email: string } }>(
    '/api/docs/:id/invitations', {
      config: fullSession,
      schema: { params, body: { type: 'object', additionalProperties: false, required: ['email', 'role'],
        properties: { ...sharingFields, email: filled(200), role: { type: 'string', enum: [...SHARING_ROLES] } } } },
    }, async (request, reply) => {
      if (!send) throw new ApiProblem('conflict', { detail: 'Email delivery is unavailable.' })
      const { user, impersonator } = await authn.requireSession(request)
      const email = request.body.email.trim().toLowerCase()
      if (!emailAddress.safeParse(email).success || user.email?.toLowerCase() === email) {
        throw new ApiProblem('invalidInput', { detail: 'Enter another person’s email address.' })
      }
      const root = request.params.id
      const { reach = 'self', excludedIds = [], role } = request.body
      const token = randomBytes(32).toString('base64url')
      const invitation = await withAccessLock(db, async client => {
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
          [root, email, user.id, role, reach, excludedIds, hash(token)],
        )
        if (!row) throw new ApiProblem('conflict', { detail: 'This address already has a pending invitation.' })
        await writeAudit(client, actorFromRequest(request, user.id, impersonator?.id), {
          action: 'document.invite', targetType: 'Invitation', targetId: row.id, after: { root, role, reach, excludedIds },
        })
        return row
      }, { impersonatorUserId: impersonator?.id })
      const url = `${site}/invitations#${token}`
      const info = 'You have been invited to a Folio document. Sign in or create an account with this address to review the invitation within seven days.'
      try {
        await send({ to: email, subject: 'Folio document invitation', text: `${info}\n\n${url}`,
          html: `<p>${info}</p><p><a href="${url}">Review invitation</a></p>` })
      } catch {
        await db.query('UPDATE document_invitations SET closed_at = now() WHERE id = $1', [invitation.id])
        throw new ApiProblem('conflict', { detail: 'Folio could not send the invitation. Try again later.' })
      }
      await db.query('UPDATE document_invitations SET sent_at = now() WHERE id = $1', [invitation.id])
      return reply.code(201).send(invitation)
    },
  )

  app.delete<{ Params: { id: string } }>('/api/invitations/:id', {
    config: fullSession, schema: { params },
  }, async (request, reply) => {
    const { user, impersonator } = await authn.requireSession(request)
    await withAccessLock(db, async client => {
      const { rows: [row] } = await client.query<{ documentId: string }>(
        'UPDATE document_invitations SET closed_at = now() WHERE id = $1 AND closed_at IS NULL RETURNING document_id AS "documentId"',
        [request.params.id],
      )
      if (!row) throw new ApiProblem('notFound')
      await checkDocumentGrant(client, await loadReader(client, user.id), row.documentId, {}, 'doc-binding.write', [])
      await writeAudit(client, actorFromRequest(request, user.id, impersonator?.id), {
        action: 'document.cancel_invite', targetType: 'Invitation', targetId: request.params.id,
      })
    }, { impersonatorUserId: impersonator?.id })
    return reply.code(204).send()
  })

  const tokenBody = { type: 'object', additionalProperties: false, properties: { token: proof } }
  app.post<{ Body: { token?: string } }>('/api/invitations/pending', {
    config: fullSession, schema: { body: tokenBody },
  }, async (request, reply) => {
    const { user } = await authn.requireSession(request)
    reply.header('Cache-Control', 'no-store')
    return { invitations: await pending(db, user.id, request.body.token) }
  })

  app.post<{ Params: { id: string }; Body: { token?: string } }>('/api/invitations/:id/accept', {
    config: fullSession, schema: { params, body: tokenBody },
  }, async request => {
    const { user, impersonator } = await authn.requireSession(request)
    return withAccessLock(db, async client => {
      const [row] = await pending(client, user.id, request.body.token, request.params.id)
      if (!row) throw new ApiProblem('notFound', { detail: 'Invitation expired, canceled or intended for another account.' })
      const role = sharingRole(row.role)
      await checkDocumentGrant(client, await loadReader(client, row.invitedBy), row.documentId, row, 'doc-binding.write', role.permissions)
      await bindSystemRole(client, { type: 'user', id: user.id }, role.name, {
        kind: 'document', documentId: row.documentId, reach: row.reach, excludedIds: row.excludedIds,
      })
      await client.query('UPDATE document_invitations SET closed_at = now(), accepted_by = $2 WHERE id = $1', [row.id, user.id])
      await writeAudit(client, actorFromRequest(request, user.id, impersonator?.id), {
        action: 'document.accept_invite', targetType: 'Invitation', targetId: row.id,
        after: { documentId: row.documentId, role: role.name, invitedBy: row.invitedBy },
      })
      return { documentId: row.documentId }
    }, { impersonatorUserId: impersonator?.id })
  })
}
