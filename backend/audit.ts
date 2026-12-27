import type { FastifyInstance, FastifyRequest } from 'fastify'
import { AUDIT_PATH, type AuditEntryView, type AuditLogResponse } from '#shared/audit.ts'
import { isUuid } from '#shared/ids.ts'
import type { Client, Database } from './db.ts'
import type { Access } from './access/access.ts'
import { authorize } from './access/authorize.ts'
import type { Authentication } from './auth/authentication.ts'
import { routeAccess } from './auth/routeAuthz.ts'
import { ApiProblem } from './errors.ts'

export interface AuditActor {
  type: 'user' | 'system' | 'anonymous'
  userId?: string | null
  impersonatorUserId?: string | null
  ip?: string | null
  userAgent?: string | null
}

export const SYSTEM_ACTOR: AuditActor = { type: 'system' }

export function actorFromRequest(
  request: FastifyRequest,
  userId?: string | null,
  impersonatorUserId?: string | null,
): AuditActor {
  const ua = request.headers['user-agent']
  return {
    type: userId ? 'user' : 'anonymous',
    userId: userId ?? null,
    impersonatorUserId: impersonatorUserId ?? null,
    ip: request.ip ?? null,
    userAgent: typeof ua === 'string' ? ua.slice(0, 512) : null,
  }
}

export const AUDIT_ACTIONS = {
  auth: ['signup', 'login', 'login_fail', 'logout', 'password_change', 'impersonate_start', 'impersonate_stop'],
  token: ['create', 'update', 'regenerate', 'revoke'],
  user: ['create', 'update', 'delete', 'disable', 'enable', 'ownership_transfer', 'password_reset', 'password_remove', 'sessions_revoke', 'admin_grant', 'admin_revoke'],
  org: ['create', 'update', 'delete'],
  rbac: ['role_create', 'role_update', 'role_delete', 'group_create', 'group_update', 'group_delete', 'member_add', 'member_remove', 'manager_add', 'manager_remove', 'bind', 'unbind'],
  space: ['create', 'update', 'delete'],
  document: ['create', 'update', 'move', 'trash', 'restore', 'purge', 'version_restore', 'share_create', 'share_revoke', 'invite', 'cancel_invite', 'accept_invite'],
  settings: ['update'],
  ai: ['key_save', 'key_delete'],
} as const

type Areas = typeof AUDIT_ACTIONS
export type AuditAction = { [A in keyof Areas]: `${A}.${Areas[A][number]}` }[keyof Areas]

export interface AuditWrite {
  action: AuditAction
  targetType: string
  targetId?: string | null
  before?: unknown
  after?: unknown
}

function normalizeJson(value: unknown): string | null {
  if (value === undefined || value === null) return null
  return JSON.stringify(value, (_k, v) => (typeof v === 'bigint' ? v.toString() : v))
}

/**
 * Writes an audit entry inside the caller's database client/transaction.
 * Never pass secrets (passwords, token secrets, API keys) in `before` or `after`.
 */
export async function writeAudit(client: Client, actor: AuditActor, entry: AuditWrite): Promise<void> {
  await client.query(
    `INSERT INTO audit_log
       (actor_type, actor_user_id, impersonator_user_id, action, target_type, target_id, before_state, after_state, ip, user_agent)
     VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9, $10)`,
    [
      actor.type,
      actor.userId ?? null,
      actor.impersonatorUserId ?? null,
      entry.action,
      entry.targetType,
      entry.targetId ?? null,
      normalizeJson(entry.before),
      normalizeJson(entry.after),
      actor.ip ?? null,
      actor.userAgent?.slice(0, 512) ?? null,
    ],
  )
}

export function auditRoutes(
  app: FastifyInstance,
  { db, authn, access }: { db: Database; authn: Authentication; access: Access },
) {
  app.get<{ Querystring: { action?: string; targetType?: string; targetId?: string; limit?: string; cursor?: string } }>(
    AUDIT_PATH,
    {
      config: routeAccess.authenticated(),
      schema: {
        querystring: {
          type: 'object',
          additionalProperties: false,
          properties: {
            action: { type: 'string', maxLength: 80 },
            targetType: { type: 'string', maxLength: 60 },
            targetId: { type: 'string', maxLength: 120 },
            limit: { type: 'string', pattern: '^[0-9]{1,3}$' },
            cursor: { type: 'string', maxLength: 120 },
          },
        },
      },
    },
    async (request, reply): Promise<AuditLogResponse> => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'access:read')
      authorize(await access.reader(user.id), 'audit.read')

      const limit = Math.min(100, Math.max(1, Number(request.query.limit ?? 50)))
      const where: string[] = []
      const params: unknown[] = []

      if (request.query.action?.trim()) {
        const prefix = request.query.action.trim().replace(/[%_\\]/g, '\\$&')
        params.push(`${prefix}%`)
        where.push(`a.action LIKE $${params.length} ESCAPE '\\'`)
      }
      if (request.query.targetType?.trim()) {
        params.push(request.query.targetType.trim())
        where.push(`a.target_type = $${params.length}`)
      }
      if (request.query.targetId?.trim()) {
        params.push(request.query.targetId.trim())
        where.push(`a.target_id = $${params.length}`)
      }
      if (request.query.cursor) {
        const parts = request.query.cursor.split('|')
        const [ts, id] = parts
        if (parts.length !== 2 || !ts || !id || !Number.isFinite(Date.parse(ts)) || !isUuid(id)) {
          throw new ApiProblem('invalidInput', { detail: 'Invalid audit cursor.' })
        }
        params.push(ts, id)
        where.push(`(a.created_at, a.id) < ($${params.length - 1}::timestamptz, $${params.length}::uuid)`)
      }

      params.push(limit + 1)
      const whereSql = where.length > 0 ? `WHERE ${where.join(' AND ')}` : ''
      const { rows } = await db.query<{
        id: string
        actorType: 'user' | 'system' | 'anonymous'
        actorId: string | null
        actorName: string | null
        actorUsername: string | null
        impId: string | null
        impName: string | null
        impUsername: string | null
        action: string
        targetType: string
        targetId: string | null
        beforeState: unknown
        afterState: unknown
        ip: string | null
        userAgent: string | null
        createdAt: Date
      }>(
        `SELECT a.id, a.actor_type AS "actorType",
                a.actor_user_id AS "actorId", u.name AS "actorName", u.username AS "actorUsername",
                a.impersonator_user_id AS "impId", imp.name AS "impName", imp.username AS "impUsername",
                a.action, a.target_type AS "targetType", a.target_id AS "targetId",
                a.before_state AS "beforeState", a.after_state AS "afterState",
                a.ip, a.user_agent AS "userAgent", a.created_at AS "createdAt"
           FROM audit_log a
           LEFT JOIN users u ON u.id = a.actor_user_id
           LEFT JOIN users imp ON imp.id = a.impersonator_user_id
          ${whereSql}
          ORDER BY a.created_at DESC, a.id DESC
          LIMIT $${params.length}`,
        params,
      )

      const hasMore = rows.length > limit
      const slice = hasMore ? rows.slice(0, limit) : rows
      const entries: AuditEntryView[] = slice.map(r => ({
        id: r.id,
        actorType: r.actorType,
        actor: r.actorId ? { id: r.actorId, name: r.actorName ?? '', username: r.actorUsername ?? '' } : null,
        impersonator: r.impId ? { id: r.impId, name: r.impName ?? '', username: r.impUsername ?? '' } : null,
        action: r.action,
        targetType: r.targetType,
        targetId: r.targetId,
        before: r.beforeState,
        after: r.afterState,
        ip: r.ip,
        userAgent: r.userAgent,
        createdAt: r.createdAt.toISOString(),
      }))

      const last = slice.at(-1)
      const nextCursor = hasMore && last ? `${last.createdAt.toISOString()}|${last.id}` : null
      return { entries, nextCursor }
    },
  )
}
