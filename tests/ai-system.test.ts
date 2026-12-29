import assert from 'node:assert/strict'
import test from 'node:test'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { jsonSchema } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import {
  AI_CONFIG_PATH,
  AI_CONVERSATIONS_PATH,
  AI_KEYS_PATH,
  aiConversationPath,
  type AiClientConfigResponse,
  type AiKeyResponse,
  type StoredAiKey,
} from '#shared/ai.ts'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { checkJson, startAiRun, type AiConnection } from '../frontend/ai/run.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('browser-direct AI endpoints: /api/ai/config, /api/ai/keys RBAC & validation, conversation isolation, no server LLM proxy', async t => {
  const harness = await createTestHarness({
    aiGateway: {
      name: 'Corp Gateway',
      url: 'https://gateway.example.com/v1',
      models: ['gpt-4o-mini', 'gpt-4o'],
      mcpUrl: 'https://gateway.example.com/mcp',
    },
  })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  const alice = await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice' })
  await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob' })

  const login = async (username: string) =>
    extractSessionCookie(
      (await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username, password: 'Password123!' } })).headers,
    )
  const aliceCookie = await login('alice')
  const bobCookie = await login('bob')

  // 1. Old server-side SSRF proxy endpoints must NOT exist
  const oldProxy = await app.inject({
    method: 'POST',
    url: '/api/ai/v1/chat/completions',
    headers: { cookie: aliceCookie },
    payload: { messages: [] },
  })
  assert.equal(oldProxy.statusCode, 404)

  const oldInline = await app.inject({
    method: 'POST',
    url: '/api/ai/inline',
    headers: { cookie: aliceCookie },
    payload: { action: 'polish', text: 'hi' },
  })
  assert.equal(oldInline.statusCode, 404)

  // 2. Gateway config requires authentication (never leaks internal URLs anonymously)
  const anonCfg = await app.inject({ method: 'GET', url: AI_CONFIG_PATH })
  assert.equal(anonCfg.statusCode, 401)
  const cfgRes = await app.inject({ method: 'GET', url: AI_CONFIG_PATH, headers: { cookie: aliceCookie } })
  assert.equal(cfgRes.statusCode, 200)
  const cfg = cfgRes.json<AiClientConfigResponse>()
  assert.equal(cfg.gateway?.name, 'Corp Gateway')
  assert.deepEqual(cfg.gateway?.models, ['gpt-4o-mini', 'gpt-4o'])

  // 3. Per-user AI key CRUD + URL validation
  const emptyKey = await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { cookie: aliceCookie } })
  assert.equal(emptyKey.statusCode, 200)
  assert.equal(emptyKey.headers['cache-control'], 'no-store')
  assert.equal(emptyKey.json<AiKeyResponse>().key, null)

  // Reject plain http:// non-localhost URLs (SSRF/cleartext guard)
  const badUrl = await app.inject({
    method: 'PUT',
    url: AI_KEYS_PATH,
    headers: { cookie: aliceCookie },
    payload: { providerId: 'compatible', baseUrl: 'http://169.254.169.254/latest', apiKey: 'sk-test-1234', model: 'gpt-4o-mini' },
  })
  assert.equal(badUrl.statusCode, 400)

  // Save valid HTTPS key
  const saved = await app.inject({
    method: 'PUT',
    url: AI_KEYS_PATH,
    headers: { cookie: aliceCookie },
    payload: { providerId: 'compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-alice-secret-key', model: 'gpt-4o-mini' },
  })
  assert.equal(saved.statusCode, 200)
  assert.equal(saved.json<StoredAiKey>().model, 'gpt-4o-mini')

  // Bob cannot see Alice's key
  const bobKey = await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { cookie: bobCookie } })
  assert.equal(bobKey.json<AiKeyResponse>().key, null)

  const missingModel = await app.inject({
    method: 'PATCH', url: AI_KEYS_PATH, headers: { cookie: aliceCookie }, payload: { model: null },
  })
  assert.equal(missingModel.statusCode, 400)

  // Patch model
  const patched = await app.inject({
    method: 'PATCH',
    url: AI_KEYS_PATH,
    headers: { cookie: aliceCookie },
    payload: { model: 'gpt-4o' },
  })
  assert.equal(patched.statusCode, 200)
  assert.equal(patched.json<StoredAiKey>().model, 'gpt-4o')

  // Delete key
  const deleted = await app.inject({ method: 'DELETE', url: AI_KEYS_PATH, headers: { cookie: aliceCookie } })
  assert.equal(deleted.statusCode, 204)

  // 4. Conversations accept headId: null and isolate per user
  const convId = 'conv-arch-qa-1'
  const putConv = await app.inject({
    method: 'PUT',
    url: aiConversationPath(convId),
    headers: { cookie: aliceCookie },
    payload: { title: 'Architecture Q&A', draft: '', headId: null, messages: [], updatedAt: Date.now() },
  })
  assert.equal(putConv.statusCode, 204)

  const aliceConvs = (await app.inject({
    method: 'GET',
    url: AI_CONVERSATIONS_PATH,
    headers: { cookie: aliceCookie },
  })).json<{ conversations: Array<{ id: string; headId: string | null }> }>()
  assert.equal(aliceConvs.conversations.length, 1)
  assert.equal(aliceConvs.conversations[0]!.id, convId)
  assert.equal(aliceConvs.conversations[0]!.headId, null)

  const bobConvs = (await app.inject({
    method: 'GET',
    url: AI_CONVERSATIONS_PATH,
    headers: { cookie: bobCookie },
  })).json<{ conversations: Array<{ id: string }> }>()
  assert.equal(bobConvs.conversations.length, 0)

  // 5. Revoking ai.use blocks /api/ai/keys cleanly (403)
  await db.query("DELETE FROM bindings WHERE subject = 'user' AND user_id = $1", [alice.id])
  const revokedRes = await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { cookie: aliceCookie } })
  assert.equal(revokedRes.statusCode, 403)
})

test('frontend/ai/run: checkJson validates schemas and startAiRun enforces option guards', async () => {
  const schema = {
    type: 'object',
    required: ['title', 'score'],
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 2, maxLength: 50 },
      score: { type: 'integer', minimum: 1, maximum: 5 },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    },
  }
  assert.equal(checkJson({ title: 'Good', score: 4, tags: ['a'] }, schema), null)
  assert.match(checkJson({ title: 'X', score: 4 }, schema)!, /at least 2/)
  assert.match(checkJson({ title: 'Good', score: 4.5 }, schema)!, /integer/)
  assert.match(checkJson({ title: 'Good', score: 4, extra: true }, schema)!, /isn't allowed/)

  const dummyConn: AiConnection = {
    provider: {
      id: 'dummy',
      label: 'Dummy',
      fields: [],
      createModel: () => { throw new Error('Should not invoke model on invalid options') },
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-1234567890' },
  }

  const emptyPrompt = await startAiRun(dummyConn, { prompt: '   ' }).result
  assert.equal(emptyPrompt.status, 'failed')

  const badToolName = await startAiRun(dummyConn, {
    prompt: 'hi',
    tools: { 'bad name!': { description: 'x', inputSchema: { type: 'object' }, execute: () => null } },
  }).result
  assert.equal(badToolName.status, 'failed')

  const outputWithTools = await startAiRun(dummyConn, {
    prompt: 'hi',
    folioTools: ['search_workspace'],
    output: { schema: { type: 'object' } },
  }).result
  assert.equal(outputWithTools.status, 'failed')
})

test('frontend/ai/run: startAiRun streams via byok-ai runAgentLoop, executes tools, and redacts API keys on error', async () => {
  let step = 0
  const streamingModel = new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'tool-call', toolCallId: 'call-1', toolName: 'lookup_note', input: JSON.stringify({ id: 'n1' }) },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              },
            ],
          }),
        }
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Summary: ' },
            { type: 'text-delta', id: 't1', delta: 'All green.' },
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 8, text: 8, reasoning: 0 },
              },
            },
          ],
        }),
      }
    },
  })

  const conn: AiConnection = {
    provider: {
      id: 'mock',
      label: 'Mock',
      fields: [],
      createModel: () => streamingModel,
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-super-secret-token-999' },
  }

  const run = startAiRun(conn, {
    prompt: 'Summarize note n1',
    tools: {
      lookup_note: {
        description: 'Look up a note',
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        execute: (input: { id: string }) => ({ id: input.id, status: 'green' }),
      },
    },
  })

  const seen: string[] = []
  for await (const ev of run.events) {
    seen.push(ev.type)
  }
  const result = await run.result
  assert.equal(result.status, 'done')
  assert.equal(result.text, 'Summary: All green.')
  assert.equal(result.toolCalls, 1)
  assert.ok(seen.includes('tool-start'))
  assert.ok(seen.includes('tool-end'))
  assert.ok(seen.includes('text-delta'))

  // Credential redaction via agentProblem on provider failure
  const failingModel = new MockLanguageModelV3({
    doStream: async () => {
      throw new Error('Upstream rejected key sk-super-secret-token-999 with 401')
    },
  })
  const failingConn: AiConnection = {
    provider: {
      id: 'mock-fail',
      label: 'Mock Fail',
      fields: [],
      createModel: () => failingModel,
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-super-secret-token-999' },
  }
  const failed = await startAiRun(failingConn, { prompt: 'Hello' }).result
  assert.equal(failed.status, 'failed')
  assert.ok(failed.error && !failed.error.includes('sk-super-secret-token-999'), 'API key must be redacted from error message')
})

test('frontend/ai/run: gatewayTools come from the gateway, count toward the limit, and close with the run', async () => {
  let step = 0
  const model = new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
      return {
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: step === 1
            ? [
                { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: JSON.stringify({ query: 'folio' }) },
                { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
              ]
            : [
                { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Found it.' }, { type: 'text-end', id: 't' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
              ],
        }),
      }
    },
  })
  const conn = { provider: { id: 'mock', createModel: () => model }, values: {} } as unknown as AiConnection
  const calls: unknown[] = []
  let closed = 0
  const gateway = async () => ({
    tools: {
      web_search: { description: 'Search', inputSchema: jsonSchema({ type: 'object' }), execute: async (input: unknown) => { calls.push(input); return { content: [{ type: 'text', text: 'one result' }] } } },
    },
    close: async () => { closed += 1 },
  })

  const run = startAiRun(conn, { prompt: 'Look up folio', gatewayTools: ['web_search'] }, {}, gateway as never)
  for await (const _event of run.events) { /* drain */ }
  const result = await run.result
  assert.equal(result.status, 'done')
  assert.equal(result.text, 'Found it.')
  assert.equal(result.toolCalls, 1)
  assert.deepEqual(calls, [{ query: 'folio' }])
  assert.equal(closed, 1, 'the gateway connection closes when the run ends')

  const missing = await startAiRun(conn, { prompt: 'x', gatewayTools: ['nope'] }, {}, gateway as never).result
  assert.equal(missing.status, 'failed')
  assert.match(missing.error!, /no tool "nope".*It has: web_search/)
  const noGateway = await startAiRun(conn, { prompt: 'x', gatewayTools: ['web_search'] }).result
  assert.equal(noGateway.status, 'failed')
  assert.match(noGateway.error!, /no workspace AI gateway/)
  // When the gateway can't be used, the run fails with the reason Folio gives.
  const otherProvider = await startAiRun(conn, { prompt: 'x', gatewayTools: ['web_search'] }, {}, { problem: 'Ask AI is connected to api.example.com.' }).result
  assert.equal(otherProvider.status, 'failed')
  assert.equal(otherProvider.error, 'Ask AI is connected to api.example.com.')
})
