import type { FastifyInstance } from 'fastify'
import {
  AI_CONFIG_PATH,
  AI_CONVERSATIONS_PATH,
  AI_KEY_BASE_URL_MAX,
  AI_KEY_MODEL_MAX,
  AI_KEY_VALUE_MAX,
  AI_KEYS_PATH,
  ASK_CONVERSATION_DRAFT_MAX,
  ASK_CONVERSATION_ID_PATTERN,
  ASK_CONVERSATION_LIST_LIMIT,
  ASK_CONVERSATION_MAX_BYTES,
  ASK_CONVERSATION_TITLE_MAX,
  type AiClientConfigResponse,
  type AiKeyResponse,
  type AskConversationsResponse,
  type SaveAiKeyInput,
  type SaveAskConversation,
  type StoredAiKey,
  type StoredAskConversation,
  type StoredAskMessage,
  type UpdateAiKeyModelInput,
} from '#shared/ai.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Authentication } from '../auth/authentication.ts'
import { routeAccess } from '../auth/routeAuthz.ts'
import type { AiGatewayConfig } from '../config.ts'
import { transaction, type Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { filled } from '../schemas.ts'

const conversationIdParams = {
  type: 'object',
  additionalProperties: false,
  required: ['id'],
  properties: {
    id: { type: 'string', pattern: ASK_CONVERSATION_ID_PATTERN },
  },
} as const

const saveConversationBody = {
  type: 'object',
  additionalProperties: false,
  required: ['title', 'draft', 'messages', 'headId', 'updatedAt'],
  properties: {
    title: { type: 'string', maxLength: ASK_CONVERSATION_TITLE_MAX },
    draft: { type: 'string', maxLength: ASK_CONVERSATION_DRAFT_MAX },
    // `null` MUST come before `string` so AJV never coerces `null` to `""`.
    headId: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 200 }] },
    updatedAt: { type: 'integer', minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
    messages: {
      type: 'array',
      maxItems: 1000,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['message', 'parentId'],
        properties: {
          message: { type: 'object', additionalProperties: true },
          parentId: { anyOf: [{ type: 'null' }, { type: 'string', maxLength: 200 }] },
        },
      },
    },
  },
} as const

const saveAiKeyBody = {
  type: 'object',
  additionalProperties: false,
  required: ['providerId', 'baseUrl', 'apiKey', 'model'],
  properties: {
    providerId: filled(64),
    baseUrl: filled(AI_KEY_BASE_URL_MAX),
    apiKey: { type: 'string', maxLength: AI_KEY_VALUE_MAX },
    model: filled(AI_KEY_MODEL_MAX),
  },
} as const

const updateAiKeyModelBody = {
  type: 'object',
  additionalProperties: false,
  required: ['model'],
  properties: {
    model: { anyOf: [{ type: 'null' }, filled(AI_KEY_MODEL_MAX)] },
  },
} as const

function validateBrowserEndpointUrl(raw: string): string {
  let parsed: URL
  try {
    parsed = new URL(raw.trim())
  } catch {
    throw new ApiProblem('invalidInput', { detail: 'AI base URL must be a valid URL.' })
  }
  if (parsed.username || parsed.password) {
    throw new ApiProblem('invalidInput', { detail: 'AI base URL must not contain embedded credentials.' })
  }
  const localHosts = new Set(['localhost', '127.0.0.1', '[::1]'])
  if (parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && localHosts.has(parsed.hostname))) {
    throw new ApiProblem('invalidInput', { detail: 'AI base URL must use https: (or http: for localhost).' })
  }
  const normalized = parsed.href.replace(/\/+$/, '')
  if (normalized.length > AI_KEY_BASE_URL_MAX) {
    throw new ApiProblem('invalidInput', { detail: `AI base URL exceeds ${AI_KEY_BASE_URL_MAX} characters.` })
  }
  return normalized
}

/**
 * Browser-direct AI backend routes:
 * - Zero server-side LLM proxying (eliminates SSRF completely; the browser calls the LLM directly).
 * - Exposes optional public workspace gateway URL/models (no secrets) at `GET /api/ai/config`.
 * - Persists each signed-in user's own AI connection key + confirmed model in PostgreSQL at
 *   `/api/ai/keys` (`Cache-Control: no-store`, gated by `ai.use`, never logged).
 * - Persists each user's branching `@kevinwang15/byok-ai` conversations at `/api/ai/conversations`.
 */
export function aiRoutes(
  app: FastifyInstance,
  {
    db,
    aiGateway,
    authn,
    access,
  }: {
    db: Database
    aiGateway?: AiGatewayConfig
    authn: Authentication
    access: Access
  },
) {
  app.get(AI_CONFIG_PATH, { config: routeAccess.authenticated() }, async (request, reply): Promise<AiClientConfigResponse> => {
    reply.header('Cache-Control', 'no-store')
    await authn.require(request, 'ai:read')
    return {
      gateway: aiGateway
        ? {
            name: aiGateway.name,
            url: aiGateway.url,
            models: aiGateway.models,
            ...(aiGateway.mcpUrl && { mcpUrl: aiGateway.mcpUrl }),
          }
        : null,
    }
  })

  app.get(AI_KEYS_PATH, { config: routeAccess.session({ allowImpersonation: false }) }, async (request, reply): Promise<AiKeyResponse> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    if (caller.impersonator) {
      throw new ApiProblem('forbidden', { detail: 'Cannot access AI keys while impersonating another user.' })
    }
    const user = caller.user
    authorize(await access.reader(user.id), 'ai.use')
    const { rows: [row] } = await db.query<{
      providerId: string
      baseUrl: string
      apiKey: string
      model: string | null
      createdAt: Date
      updatedAt: Date
    }>(
      `SELECT provider_id AS "providerId", base_url AS "baseUrl", api_key AS "apiKey",
              model, created_at AS "createdAt", updated_at AS "updatedAt"
         FROM user_ai_keys
        WHERE user_id = $1`,
      [user.id],
    )
    return {
      key: row
        ? {
            providerId: row.providerId,
            baseUrl: row.baseUrl,
            apiKey: row.apiKey,
            model: row.model,
            createdAt: row.createdAt.toISOString(),
            updatedAt: row.updatedAt.toISOString(),
          }
        : null,
    }
  })

  app.put<{ Body: SaveAiKeyInput }>(
    AI_KEYS_PATH,
    { config: routeAccess.session({ allowImpersonation: false }), schema: { body: saveAiKeyBody } },
    async (request, reply): Promise<StoredAiKey> => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot modify AI keys while impersonating another user.' })
      }
      const user = caller.user
      authorize(await access.reader(user.id), 'ai.use')
      const baseUrl = validateBrowserEndpointUrl(request.body.baseUrl)
      const providerId = request.body.providerId.trim()
      const apiKey = request.body.apiKey.trim()
      const model = request.body.model.trim()
      const saved = await transaction(db, async client => {
        const { rows: [row] } = await client.query<{ createdAt: Date; updatedAt: Date }>(
          `INSERT INTO user_ai_keys (user_id, provider_id, base_url, api_key, model, updated_at)
           VALUES ($1, $2, $3, $4, $5, now())
           ON CONFLICT (user_id) DO UPDATE
             SET provider_id = excluded.provider_id,
                 base_url = excluded.base_url,
                 api_key = excluded.api_key,
                 model = excluded.model,
                 updated_at = now()
           RETURNING created_at AS "createdAt", updated_at AS "updatedAt"`,
          [user.id, providerId, baseUrl, apiKey, model],
        )
        await writeAudit(client, actorFromRequest(request, user.id), {
          action: 'ai.key_save',
          targetType: 'UserAiKey',
          targetId: user.id,
          after: { providerId, baseUrl, model },
        })
        return row
      })
      request.log.info({ user: user.id, providerId, model }, 'Saved browser-direct AI key')
      return {
        providerId,
        baseUrl,
        apiKey,
        model,
        createdAt: saved.createdAt.toISOString(),
        updatedAt: saved.updatedAt.toISOString(),
      }
    },
  )

  app.patch<{ Body: UpdateAiKeyModelInput }>(
    AI_KEYS_PATH,
    { config: routeAccess.session({ allowImpersonation: false }), schema: { body: updateAiKeyModelBody } },
    async (request, reply): Promise<StoredAiKey> => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot modify AI keys while impersonating another user.' })
      }
      const user = caller.user
      authorize(await access.reader(user.id), 'ai.use')
      const nextModel = request.body.model === null ? null : request.body.model.trim()
      const row = await transaction(db, async client => {
        const { rows: [updated] } = await client.query<{
          providerId: string
          baseUrl: string
          apiKey: string
          model: string | null
          createdAt: Date
          updatedAt: Date
        }>(
          `UPDATE user_ai_keys
              SET model = $2, updated_at = now()
            WHERE user_id = $1
            RETURNING provider_id AS "providerId", base_url AS "baseUrl", api_key AS "apiKey",
                      model, created_at AS "createdAt", updated_at AS "updatedAt"`,
          [user.id, nextModel],
        )
        if (!updated) throw new ApiProblem('notFound', { detail: 'No stored AI key found.' })
        await writeAudit(client, actorFromRequest(request, user.id), {
          action: 'ai.key_save',
          targetType: 'UserAiKey',
          targetId: user.id,
          after: { providerId: updated.providerId, model: updated.model },
        })
        return updated
      })
      return {
        providerId: row.providerId,
        baseUrl: row.baseUrl,
        apiKey: row.apiKey,
        model: row.model,
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      }
    },
  )

  app.delete(AI_KEYS_PATH, { config: routeAccess.session({ allowImpersonation: false }) }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    if (caller.impersonator) {
      throw new ApiProblem('forbidden', { detail: 'Cannot modify AI keys while impersonating another user.' })
    }
    const user = caller.user
    authorize(await access.reader(user.id), 'ai.use')
    await transaction(db, async client => {
      await client.query('DELETE FROM user_ai_keys WHERE user_id = $1', [user.id])
      await writeAudit(client, actorFromRequest(request, user.id), {
        action: 'ai.key_delete',
        targetType: 'UserAiKey',
        targetId: user.id,
      })
    })
    request.log.info({ user: user.id }, 'Removed stored AI key')
    return reply.status(204).send()
  })

  // Server-persisted branching ConversationStore for @kevinwang15/byok-ai
  app.get(
    AI_CONVERSATIONS_PATH,
    { config: routeAccess.authenticated({ allowImpersonation: false }) },
    async (request, reply): Promise<AskConversationsResponse> => {
      reply.header('Cache-Control', 'no-store')
      const user = await authn.require(request, 'ai:read')
      authorize(await access.reader(user.id), 'ai.use')
      const { rows } = await db.query<{
        id: string
        title: string
        draft: string
        messages: StoredAskMessage[]
        headId: string | null
        updatedAt: string
      }>(
        `SELECT id, title, draft, messages, head_id AS "headId", updated_at AS "updatedAt"
           FROM ask_conversations
          WHERE user_id = $1
          ORDER BY updated_at DESC, id DESC
          LIMIT $2`,
        [user.id, ASK_CONVERSATION_LIST_LIMIT],
      )
      const conversations: StoredAskConversation[] = rows.map(r => ({
        id: r.id,
        title: r.title,
        draft: r.draft,
        messages: Array.isArray(r.messages) ? r.messages : [],
        headId: r.headId,
        updatedAt: Number(r.updatedAt),
      }))
      return { conversations }
    },
  )

  app.put<{ Params: { id: string }; Body: SaveAskConversation }>(
    `${AI_CONVERSATIONS_PATH}/:id`,
    {
      config: routeAccess.authenticated({ allowImpersonation: false }),
      bodyLimit: ASK_CONVERSATION_MAX_BYTES,
      schema: { params: conversationIdParams, body: saveConversationBody },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')
      const { title, draft, messages, headId, updatedAt } = request.body
      await db.query(
        `INSERT INTO ask_conversations (user_id, id, title, draft, messages, head_id, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
         ON CONFLICT (user_id, id) DO UPDATE
           SET title = excluded.title,
               draft = excluded.draft,
               messages = excluded.messages,
               head_id = excluded.head_id,
               updated_at = excluded.updated_at`,
        [user.id, request.params.id, title, draft, JSON.stringify(messages), headId, Math.trunc(updatedAt)],
      )
      return reply.status(204).send()
    },
  )

  app.delete<{ Params: { id: string } }>(
    `${AI_CONVERSATIONS_PATH}/:id`,
    {
      config: routeAccess.authenticated({ allowImpersonation: false }),
      schema: { params: conversationIdParams },
    },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')
      await db.query('DELETE FROM ask_conversations WHERE user_id = $1 AND id = $2', [user.id, request.params.id])
      return reply.status(204).send()
    },
  )
}
