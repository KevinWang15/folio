import assert from 'node:assert/strict'
import test from 'node:test'
import { ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import { docPath, type DocumentDetail } from '#shared/documents.ts'
import type { SpaceSummary } from '#shared/spaces.ts'
import { MCP_PATH, TOKENS_PATH, type CreatedTokenResponse, type TokenPermissions } from '#shared/tokens.ts'
import { createTestHarness, json, type TestHarness } from './helpers.ts'

interface ToolResult { isError?: boolean; content: [{ text: string }] }

async function mcpFixture(harness: TestHarness) {
  const { app } = harness.folio
  const admin = await harness.user('ada', { admin: true })
  let made = 0
  const token = async (permissions: TokenPermissions) => json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: admin.cookie }, payload: { name: `MCP ${++made}`, permissions },
  }), 201).secret
  const call = (secret: string, name: string, args: Record<string, unknown> = {}, headers: Record<string, string> = {}) => app.inject({
    method: 'POST', url: MCP_PATH,
    headers: { authorization: `Bearer ${secret}`, accept: 'application/json, text/event-stream', ...headers },
    payload: { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } },
  })
  /** Calls a tool and returns its result, which is an error result when `isError` is set. */
  const tool = async (secret: string, name: string, args: Record<string, unknown> = {}) => json<{ result: ToolResult }>(await call(secret, name, args)).result
  const succeeded = (result: ToolResult) => {
    assert.equal(result.isError, undefined, result.content[0].text)
    return result
  }
  /** The JSON a successful tool call returns. */
  const data = <T>(result: ToolResult) => JSON.parse(succeeded(result).content[0].text) as T
  return { admin, token, call, tool, succeeded, data }
}

test('MCP needs a valid token and refuses browsers from other origins', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { token, call } = await mcpFixture(harness)
  assert.equal((await app.inject({ method: 'POST', url: MCP_PATH, payload: {} })).statusCode, 401)
  assert.equal((await app.inject({ method: 'POST', url: MCP_PATH, headers: { authorization: 'Bearer flpat_invalid' }, payload: {} })).statusCode, 401)
  const secret = await token({ docs: 'read', spaces: 'read' })
  const whoami = await call(secret, 'whoami')
  assert.equal(whoami.statusCode, 200)
  assert.match(whoami.body, /ada/)
  assert.equal((await call(secret, 'whoami', {}, { origin: 'https://attacker.example' })).statusCode, 403)
})

test('a tool the token may not use names the missing permission and where to grant it', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { admin, token, tool, data } = await mcpFixture(harness)
  const writer = await token({ spaces: 'write' })
  const { rootId } = json<OrgTreeView>(await harness.folio.app.inject({ url: ORG_PATH, headers: { cookie: admin.cookie } }))
  const space = data<SpaceSummary>(await tool(writer, 'create_space', { name: 'Agent Space', orgNodeId: rootId }))
  const denied = await tool(await token({ docs: 'read', spaces: 'read' }), 'create_document', { spaceId: space.id, title: 'Blocked', markdown: 'hi' })
  assert.equal(denied.isError, true)
  assert.match(denied.content[0].text, /docs:write/)
  assert.match(denied.content[0].text, /\/settings/)
})

test('MCP tools create, list, search, read sections of, browse, patch and discuss documents', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { admin, token, tool, succeeded, data } = await mcpFixture(harness)
  const secret = await token({ docs: 'write', spaces: 'write', comments: 'write', versions: 'read' })
  const { rootId } = json<OrgTreeView>(await harness.folio.app.inject({ url: ORG_PATH, headers: { cookie: admin.cookie } }))
  const space = data<SpaceSummary>(await tool(secret, 'create_space', { name: 'Agent Space', orgNodeId: rootId }))
  const { id } = data<{ id: string }>(await tool(secret, 'create_document', {
    spaceId: space.id, title: 'Spec', markdown: '# Spec\n\n## Alpha\n\nAlpha line\n\n## Beta\n\nBeta line',
  }))

  const listed = data<{ documents: Array<{ id: string }> }>(await tool(secret, 'list_documents', { view: 'recent', limit: 10 }))
  assert.ok(listed.documents.some(d => d.id === id))
  const searched = data<{ hits: Array<{ id: string; snippet: unknown; headings?: string[] }> }>(await tool(secret, 'search_documents', { query: 'Alpha line' }))
  const hit = searched.hits.find(h => h.id === id)
  assert.equal(typeof hit?.snippet, 'string')
  assert.ok(hit?.headings?.includes('Alpha'))
  const section = data<{ matchedSection?: string; markdown: string }>(await tool(secret, 'read_document', { id, section: 'Beta' }))
  assert.equal(section.matchedSection, 'Beta')
  assert.match(section.markdown, /Beta line/)
  assert.doesNotMatch(section.markdown, /Alpha line/)
  const tree = data<{ tree: Array<{ id: string }> }>(await tool(secret, 'get_space_tree', { spaceId: space.id }))
  assert.ok(tree.tree.some(n => n.id === id))

  const patched = data<{ ok: boolean; id: string; title: string; url: string; hunksApplied: number; yjsEpoch: number }>(await tool(secret, 'patch_document', {
    id, patch: '*** Begin Patch\n@@ ## Alpha\n ## Alpha\n \n-Alpha line\n+Alpha updated\n*** End Patch', createSnapshot: true, changeSummary: 'Surgical patch via MCP',
  }))
  assert.equal(patched.ok, true)
  assert.equal(patched.id, id)
  assert.equal(patched.title, 'Spec')
  assert.match(patched.url, new RegExp(`/docs/${id}$`))
  assert.equal(patched.hunksApplied, 1)
  assert.equal(patched.yjsEpoch, 2)
  const page = json<DocumentDetail>(await harness.folio.app.inject({ url: docPath(id), headers: { cookie: admin.cookie } }))
  assert.match(page.markdown, /Alpha updated/)
  assert.match(page.markdown, /Beta line/)

  const thread = data<{ id: string }>(await tool(secret, 'add_document_comment', { id, body: 'Looks solid!' }))
  succeeded(await tool(secret, 'reply_to_comment', { id, threadId: thread.id, body: 'Agreed.' }))
  const comments = data<{ threads: Array<{ messages: unknown[] }> }>(await tool(secret, 'list_document_comments', { id }))
  assert.equal(comments.threads[0]?.messages.length, 2)
  succeeded(await tool(secret, 'resolve_comment', { id, threadId: thread.id, status: 'resolved' }))
})
