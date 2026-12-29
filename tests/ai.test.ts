import assert from 'node:assert/strict'
import test from 'node:test'
import {
  AI_CONFIG_PATH,
  AI_CONVERSATIONS_PATH,
  AI_KEYS_PATH,
  aiConversationPath,
  type AiClientConfigResponse,
  type AiKeyResponse,
  type StoredAiKey,
} from '#shared/ai.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { createTestHarness, json } from './helpers.ts'

interface Conversation { id: string; headId: string | null; messages: unknown[] }

test('the workspace gateway configuration is for signed-in people only', async t => {
  const harness = await createTestHarness({
    aiGateway: { name: 'Corp Gateway', url: 'https://gateway.example.com/v1', models: ['gpt-4o-mini', 'gpt-4o'], mcpUrl: 'https://gateway.example.com/mcp' },
  })
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('alice')
  assert.equal((await app.inject({ url: AI_CONFIG_PATH })).statusCode, 401)
  const { gateway } = json<AiClientConfigResponse>(await app.inject({ url: AI_CONFIG_PATH, headers: { cookie } }))
  assert.equal(gateway?.name, 'Corp Gateway')
  assert.deepEqual(gateway?.models, ['gpt-4o-mini', 'gpt-4o'])
})

test('each person keeps one private AI key, over HTTPS only, and never through a token', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const alice = await harness.user('alice')
  const bob = await harness.user('bob')
  const key = (cookie: string) => app.inject({ url: AI_KEYS_PATH, headers: { cookie } })
  const save = (baseUrl: string) => app.inject({
    method: 'PUT', url: AI_KEYS_PATH, headers: { cookie: alice.cookie },
    payload: { providerId: 'compatible', baseUrl, apiKey: 'sk-alice-secret-key', model: 'gpt-4o-mini' },
  })
  const empty = await key(alice.cookie)
  assert.equal(json<AiKeyResponse>(empty).key, null)
  assert.equal(empty.headers['cache-control'], 'no-store')
  assert.equal((await save('http://169.254.169.254/latest')).statusCode, 400)
  assert.equal(json<StoredAiKey>(await save('https://api.openai.com/v1')).model, 'gpt-4o-mini')
  assert.equal(json<AiKeyResponse>(await key(bob.cookie)).key, null)
  const { secret } = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: alice.cookie }, payload: { name: 'AI PAT', permissions: { ai: 'write', docs: 'read' } },
  }), 201)
  assert.equal((await app.inject({ url: AI_KEYS_PATH, headers: { authorization: `Bearer ${secret}` } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'DELETE', url: AI_KEYS_PATH, headers: { cookie: alice.cookie } })).statusCode, 204)
})

test('Ask AI conversations keep their branches and belong to one person', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const alice = await harness.user('alice')
  const bob = await harness.user('bob')
  const save = async (id: string, conversation: object) => {
    const response = await app.inject({
      method: 'PUT', url: aiConversationPath(id), headers: { cookie: alice.cookie },
      payload: { title: 'Architecture Q&A', draft: '', updatedAt: Date.now(), ...conversation },
    })
    assert.equal(response.statusCode, 204, response.body)
  }
  await save('conv_branch_test', {
    headId: 'm2',
    messages: [
      { message: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'Summarize RFC' }] }, parentId: null },
      { message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Summary here.' }] }, parentId: 'm1' },
    ],
  })
  await save('conv-empty', { headId: null, messages: [] })
  const list = async (cookie: string) =>
    json<{ conversations: Conversation[] }>(await app.inject({ url: AI_CONVERSATIONS_PATH, headers: { cookie } })).conversations
  const saved = await list(alice.cookie)
  assert.deepEqual(saved.map(c => [c.id, c.headId, c.messages.length]).sort(), [['conv-empty', null, 0], ['conv_branch_test', 'm2', 2]])
  assert.deepEqual(await list(bob.cookie), [])
})

test('without ai.use, the AI key is out of reach', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const alice = await harness.user('alice')
  await harness.db.query("DELETE FROM bindings WHERE subject = 'user' AND user_id = $1", [alice.id])
  assert.equal((await harness.folio.app.inject({ url: AI_KEYS_PATH, headers: { cookie: alice.cookie } })).statusCode, 403)
})
