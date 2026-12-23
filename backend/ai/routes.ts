import { randomUUID } from 'node:crypto'
import { createOpenAI } from '@ai-sdk/openai'
import { streamText } from 'ai'
import type { FastifyInstance } from 'fastify'
import {
  AI_CONVERSATIONS_PATH,
  AI_INLINE_PATH,
  AI_PROXY_BASE_PATH,
  AI_STATUS_PATH,
  ASK_CONVERSATION_DRAFT_MAX,
  ASK_CONVERSATION_ID_PATTERN,
  ASK_CONVERSATION_LIST_LIMIT,
  ASK_CONVERSATION_MAX_BYTES,
  ASK_CONVERSATION_TITLE_MAX,
  type AiProviderConfig,
  type AiStatusResponse,
  type AskConversationsResponse,
  type InlineAiAction,
  type InlineAiRequest,
  type InlineAiStreamEvent,
  type SaveAskConversation,
  type StoredAskMessage,
} from '#shared/ai.ts'
import type { AiConfig } from '../config.ts'
import type { Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import type { Authentication } from '../auth/authentication.ts'
import type { DocumentRepository } from '../documents/repository.ts'
import type { FolioSearch } from '../search/index.ts'
import { loadUserAiConfig } from '../settings/routes.ts'
import type { SpaceRepository } from '../spaces/repository.ts'
import type { VersionRepository } from '../versions/repository.ts'

const INLINE_INSTRUCTIONS: Record<InlineAiAction, string> = {
  summarize: 'Produce a concise, structured summary in Markdown highlighting the key points and conclusions. Match the document language.',
  'action-items': 'Extract every concrete action item, owner (if mentioned), and next step as a Markdown task checklist (`- [ ] ...`). Match the document language.',
  polish: 'Rewrite the selected text so it is clearer, more concise, and better structured while preserving all facts and technical accuracy. Return only the improved Markdown.',
  'fix-grammar': 'Fix grammar, spelling, punctuation, and awkward phrasing while preserving meaning and Markdown formatting. Return only the corrected Markdown.',
  shorter: 'Make the selected text noticeably more concise without losing essential facts. Return only the shortened Markdown.',
  longer: 'Expand the selected text with helpful detail, concrete explanation, and clear structure. Return only the expanded Markdown.',
  'translate-en': 'Translate the text into natural, idiomatic English while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.',
  'translate-zh': 'Translate the text into natural, idiomatic Simplified Chinese (简体中文) while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.',
  'translate-ja': 'Translate the text into natural Japanese while preserving all Markdown formatting, links, and code blocks. Return only the translated Markdown.',
  continue: 'Continue writing seamlessly from where the text ends, matching tone, structure, and language. Return only the new continuation in Markdown.',
  outline: 'Generate a clean, well-structured Markdown document outline with headings and brief bullet points. Match the prompt/document language.',
  custom: 'Follow the user instruction carefully and return clean Markdown.',
}

const idParams = {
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
    // `null` before `string` so AJV never coerces null to "".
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

function resolveProvider(
  serverConfig: AiConfig | undefined,
  userConfig: AiProviderConfig | null,
  override?: Partial<AiProviderConfig>,
): AiProviderConfig | null {
  if (override?.apiUrl && override?.apiKey && override?.model) {
    return { apiUrl: override.apiUrl.replace(/\/+$/, ''), apiKey: override.apiKey, model: override.model }
  }
  if (userConfig) return userConfig
  return serverConfig ?? null
}

function writeSse(reply: { raw: NodeJS.WritableStream }, event: InlineAiStreamEvent): void {
  reply.raw.write(`data: ${JSON.stringify(event)}\n\n`)
}

export function aiRoutes(
  app: FastifyInstance,
  {
    db,
    serverAiConfig,
    authn,
    access,
  }: {
    db: Database
    serverAiConfig?: AiConfig
    authn: Authentication
    access: Access
    docs?: DocumentRepository
    spaces?: SpaceRepository
    versions?: VersionRepository
    search?: FolioSearch
  },
) {
  app.get(AI_STATUS_PATH, async (request, reply): Promise<AiStatusResponse> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.caller(request)
    const userCfg = caller ? await loadUserAiConfig(db, caller.user.id) : null
    return {
      serverConfigured: Boolean(serverAiConfig),
      serverModel: serverAiConfig?.model ?? null,
      userConfigured: Boolean(userCfg),
      userModel: userCfg?.model ?? null,
      ready: Boolean(serverAiConfig || userCfg),
    }
  })

  // Per-user branching Ask AI conversation history (strictly gated by `ai.use` via policy.ts)
  app.get(AI_CONVERSATIONS_PATH, async (request, reply): Promise<AskConversationsResponse> => {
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
    return {
      conversations: rows.map(r => ({
        id: r.id,
        title: r.title,
        draft: r.draft,
        messages: r.messages,
        headId: r.headId,
        updatedAt: Number(r.updatedAt),
      })),
    }
  })

  app.put<{ Params: { id: string }; Body: SaveAskConversation }>(
    `${AI_CONVERSATIONS_PATH}/:id`,
    { bodyLimit: ASK_CONVERSATION_MAX_BYTES, schema: { params: idParams, body: saveConversationBody } },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')
      const { title, draft, messages, headId, updatedAt } = request.body
      await db.query(
        `INSERT INTO ask_conversations (user_id, id, title, draft, messages, head_id, updated_at)
         VALUES ($1, $2, $3, $4, $5::jsonb, $6, $7)
         ON CONFLICT (user_id, id) DO UPDATE SET
           title = excluded.title,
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
    { schema: { params: idParams } },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')
      await db.query('DELETE FROM ask_conversations WHERE user_id = $1 AND id = $2', [user.id, request.params.id])
      return reply.status(204).send()
    },
  )

  /**
   * OpenAI-compatible streaming Chat Completions proxy so `@kevinwang15/byok-ai` in the browser
   * can run its full multi-step tool/workspace/page-context loop against either the server-configured
   * provider (`AI_API_URL`/`AI_API_KEY`/`AI_MODEL`) or the user's server-saved Settings BYOK key
   * without exposing the server secret to the browser. Strictly gated by `ai.use`.
   */
  app.post<{ Body: Record<string, unknown> }>(
    `${AI_PROXY_BASE_PATH}/chat/completions`,
    { bodyLimit: 8 * 1024 * 1024 },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')
      const userCfg = await loadUserAiConfig(db, user.id)
      const provider = resolveProvider(serverAiConfig, userCfg)
      if (!provider) {
        throw new ApiProblem('aiUnavailable', {
          detail: 'No server or saved AI provider configured. Connect your own endpoint in the Assistant Setup panel or Settings -> AI.',
        })
      }

      const abort = new AbortController()
      request.raw.on('close', () => abort.abort())

      const upstreamBody = {
        ...(request.body ?? {}),
        model: provider.model,
      }
      const upstream = await fetch(`${provider.apiUrl}/chat/completions`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${provider.apiKey}`,
        },
        body: JSON.stringify(upstreamBody),
        signal: abort.signal,
      })

      const contentType = upstream.headers.get('content-type') ?? 'application/json'
      reply.hijack()
      reply.raw.writeHead(upstream.status, {
        'Content-Type': contentType,
        'Cache-Control': 'no-cache, no-transform',
        'X-Accel-Buffering': 'no',
      })

      if (!upstream.body) {
        reply.raw.end()
        return
      }
      const reader = upstream.body.getReader()
      try {
        for (;;) {
          const { done, value } = await reader.read()
          if (done) break
          reply.raw.write(value)
        }
      } catch {
        // Client closed connection
      } finally {
        reader.releaseLock()
        reply.raw.end()
      }
    },
  )

  // Inline Document AI Copilot (/ai slash command & selection floating toolbar)
  app.post<{ Body: InlineAiRequest }>(
    AI_INLINE_PATH,
    { bodyLimit: 1024 * 1024 },
    async (request, reply) => {
      const user = await authn.require(request, 'ai:write')
      authorize(await access.reader(user.id), 'ai.use')

      const userCfg = await loadUserAiConfig(db, user.id)
      const provider = resolveProvider(serverAiConfig, userCfg, request.body.overrideConfig)
      if (!provider) {
        throw new ApiProblem('aiUnavailable', {
          detail: 'No AI model configured. Connect a provider in Ask AI Setup or configure Settings -> AI.',
        })
      }

      const { action, documentTitle, selectedText, surroundingText, customPrompt } = request.body
      const instruction = INLINE_INSTRUCTIONS[action] ?? INLINE_INSTRUCTIONS.custom
      const userParts = [
        documentTitle ? `Document title: ${documentTitle}` : '',
        customPrompt ? `User instruction: ${customPrompt}` : '',
        selectedText ? `Selected text:\n"""\n${selectedText.slice(0, 12_000)}\n"""` : '',
        surroundingText ? `Surrounding document context:\n"""\n${surroundingText.slice(0, 10_000)}\n"""` : '',
      ].filter(Boolean)

      reply.hijack()
      reply.raw.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache, no-transform',
        Connection: 'keep-alive',
        'X-Accel-Buffering': 'no',
      })

      const openai = createOpenAI({ baseURL: provider.apiUrl, apiKey: provider.apiKey })
      const abort = new AbortController()
      request.raw.on('close', () => abort.abort())

      try {
        const result = streamText({
          model: openai.chat(provider.model),
          system: `You are Folio's inline Markdown writing copilot. ${instruction} Never wrap the entire response in an outer markdown code fence.`,
          prompt: userParts.join('\n\n') || `Generate helpful Markdown content (${randomUUID().slice(0, 4)}).`,
          abortSignal: abort.signal,
        })
        let fullText = ''
        for await (const delta of result.textStream) {
          fullText += delta
          writeSse(reply, { type: 'text-delta', text: delta })
        }
        writeSse(reply, { type: 'done', text: fullText })
      } catch (error) {
        if (!abort.signal.aborted) {
          writeSse(reply, { type: 'error', error: error instanceof Error ? error.message : 'Inline AI request failed.' })
        }
      } finally {
        reply.raw.end()
      }
    },
  )
}
