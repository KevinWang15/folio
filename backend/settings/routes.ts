import type { FastifyInstance } from 'fastify'
import type { AiProviderConfig } from '#shared/ai.ts'
import type { Database } from '../db.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Authentication } from '../auth/authentication.ts'

export interface UserSettings {
  theme: 'system' | 'light' | 'dark'
  accent: string
  language: 'en' | 'zh'
  sidebarCollapsed: boolean
  editorWidth: 'normal' | 'wide'
  aiConfig: Partial<AiProviderConfig> | null
}

const DEFAULT_SETTINGS: UserSettings = {
  theme: 'system',
  accent: 'indigo',
  language: 'en',
  sidebarCollapsed: false,
  editorWidth: 'normal',
  aiConfig: null,
}

export async function loadUserAiConfig(db: Database, userId: string): Promise<AiProviderConfig | null> {
  const { rows: [row] } = await db.query<{ aiConfig: Partial<AiProviderConfig> | null }>(
    'SELECT ai_config AS "aiConfig" FROM user_settings WHERE user_id = $1',
    [userId],
  )
  const cfg = row?.aiConfig
  if (cfg?.apiUrl && cfg?.apiKey && cfg?.model) {
    return { apiUrl: cfg.apiUrl.replace(/\/+$/, ''), apiKey: cfg.apiKey, model: cfg.model }
  }
  return null
}

export function settingsRoutes(
  app: FastifyInstance,
  { db, authn, access }: { db: Database; authn: Authentication; access: Access },
) {
  app.get('/api/settings', async (request, reply): Promise<UserSettings> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    authorize(await access.reader(caller.user.id), 'setting.read')
    const { rows: [row] } = await db.query<{
      theme: 'system' | 'light' | 'dark'
      accent: string
      language: 'en' | 'zh'
      sidebarCollapsed: boolean
      editorWidth: 'normal' | 'wide'
      aiConfig: Partial<AiProviderConfig> | null
    }>(
      `SELECT theme, accent, language, sidebar_collapsed AS "sidebarCollapsed",
              editor_width AS "editorWidth", ai_config AS "aiConfig"
         FROM user_settings WHERE user_id = $1`,
      [caller.user.id],
    )
    if (!row) return DEFAULT_SETTINGS
    return {
      ...row,
      // Mask API key when returning settings to browser
      aiConfig: row.aiConfig
        ? {
            apiUrl: row.aiConfig.apiUrl ?? '',
            model: row.aiConfig.model ?? '',
            apiKey: row.aiConfig.apiKey ? '••••••••' : '',
          }
        : null,
    }
  })

  app.patch<{ Body: Partial<UserSettings> }>(
    '/api/settings',
    {
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          properties: {
            theme: { type: 'string', enum: ['system', 'light', 'dark'] },
            accent: { type: 'string', enum: ['indigo', 'blue', 'emerald', 'fuchsia', 'rose', 'amber', 'slate'] },
            language: { type: 'string', enum: ['en', 'zh'] },
            sidebarCollapsed: { type: 'boolean' },
            editorWidth: { type: 'string', enum: ['normal', 'wide'] },
            aiConfig: {
              anyOf: [
                { type: 'null' },
                {
                  type: 'object',
                  additionalProperties: false,
                  properties: {
                    apiUrl: { type: 'string', maxLength: 500 },
                    apiKey: { type: 'string', maxLength: 500 },
                    model: { type: 'string', maxLength: 160 },
                  },
                },
              ],
            },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      authorize(await access.reader(caller.user.id), 'setting.write')
      const b = request.body

      let nextAiConfig: Partial<AiProviderConfig> | null | undefined = b.aiConfig
      if (b.aiConfig && b.aiConfig.apiKey === '••••••••') {
        const existing = await loadUserAiConfig(db, caller.user.id)
        nextAiConfig = { ...b.aiConfig, apiKey: existing?.apiKey ?? '' }
      }

      await db.query(
        `INSERT INTO user_settings (user_id, theme, accent, language, sidebar_collapsed, editor_width, ai_config, updated_at)
         VALUES ($1, COALESCE($2, 'system'), COALESCE($3, 'indigo'), COALESCE($4, 'en'), COALESCE($5, false), COALESCE($6, 'normal'), $7::jsonb, now())
         ON CONFLICT (user_id) DO UPDATE
           SET theme = COALESCE($2, user_settings.theme),
               accent = COALESCE($3, user_settings.accent),
               language = COALESCE($4, user_settings.language),
               sidebar_collapsed = COALESCE($5, user_settings.sidebar_collapsed),
               editor_width = COALESCE($6, user_settings.editor_width),
               ai_config = CASE WHEN $8::boolean THEN $7::jsonb ELSE user_settings.ai_config END,
               updated_at = now()`,
        [
          caller.user.id,
          b.theme ?? null,
          b.accent ?? null,
          b.language ?? null,
          b.sidebarCollapsed ?? null,
          b.editorWidth ?? null,
          nextAiConfig !== undefined ? JSON.stringify(nextAiConfig) : null,
          b.aiConfig !== undefined,
        ],
      )
      return { ok: true }
    },
  )
}
