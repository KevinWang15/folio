import type { FastifyInstance } from 'fastify'
import { transaction, type Database } from '../db.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'

export interface UserSettings {
  theme: 'system' | 'light' | 'dark'
  accent: string
  sidebarCollapsed: boolean
  editorWidth: 'normal' | 'wide'
}

const DEFAULT_SETTINGS: UserSettings = {
  theme: 'system',
  accent: 'indigo',
  sidebarCollapsed: false,
  editorWidth: 'normal',
}

export function settingsRoutes(
  app: FastifyInstance,
  { db, authn, access }: { db: Database; authn: Authentication; access: Access },
) {
  app.get('/api/settings', { config: routeAccess.authenticated() }, async (request, reply): Promise<UserSettings> => {
    reply.header('Cache-Control', 'no-store')
    const user = await authn.require(request, 'settings:read')
    authorize(await access.reader(user.id), 'setting.read')
    const { rows: [row] } = await db.query<UserSettings>(
      `SELECT theme, accent, sidebar_collapsed AS "sidebarCollapsed",
              editor_width AS "editorWidth"
         FROM user_settings WHERE user_id = $1`,
      [user.id],
    )
    return row ?? DEFAULT_SETTINGS
  })

  app.patch<{ Body: Partial<UserSettings> }>(
    '/api/settings',
    {
      config: routeAccess.authenticated(),
      schema: {
        body: {
          type: 'object',
          minProperties: 1,
          additionalProperties: false,
          properties: {
            theme: { type: 'string', enum: ['system', 'light', 'dark'] },
            accent: { type: 'string', enum: ['indigo', 'blue', 'emerald', 'fuchsia', 'rose', 'amber', 'slate'] },
            sidebarCollapsed: { type: 'boolean' },
            editorWidth: { type: 'string', enum: ['normal', 'wide'] },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'settings:write')
      authorize(await access.reader(user.id), 'setting.write')
      const b = request.body
      const caller = await authn.caller(request)
      const impId = caller?.via === 'session' ? caller.impersonator?.id : undefined

      await transaction(db, async client => {
        await client.query(
          `INSERT INTO user_settings (user_id, theme, accent, sidebar_collapsed, editor_width, updated_at)
           VALUES ($1, COALESCE($2, 'system'), COALESCE($3, 'indigo'), COALESCE($4, false), COALESCE($5, 'normal'), now())
           ON CONFLICT (user_id) DO UPDATE
             SET theme = COALESCE($2, user_settings.theme),
                 accent = COALESCE($3, user_settings.accent),
                 sidebar_collapsed = COALESCE($4, user_settings.sidebar_collapsed),
                 editor_width = COALESCE($5, user_settings.editor_width),
                 updated_at = now()`,
          [
            user.id,
            b.theme ?? null,
            b.accent ?? null,
            b.sidebarCollapsed ?? null,
            b.editorWidth ?? null,
          ],
        )
        await writeAudit(client, actorFromRequest(request, user.id, impId), {
          action: 'settings.update',
          targetType: 'Settings',
          targetId: user.id,
          after: b,
        })
      })
      return { ok: true }
    },
  )
}
