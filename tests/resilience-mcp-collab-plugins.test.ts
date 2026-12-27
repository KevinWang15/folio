import '../backend/env.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import { Y } from 'markora/collab'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { renderIndexHtml } from '../backend/app.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { isAllowedNonWriterUpdate } from '../backend/collab/server.ts'
import { transaction } from '../backend/db.ts'
import { SearchUnavailableError, type FolioSearch } from '../backend/search/index.ts'
import { dedupeListResult } from '../shared/plugins.ts'
import { ORG_PATH, type OrgTreeView } from '../shared/access.ts'
import { DOCS_PATH, type DocumentDetail } from '../shared/documents.ts'
import { SEARCH_PATH, type SearchResults } from '../shared/search.ts'
import { PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '../shared/tokens.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('BASE_PATH index rewriting, /llms.txt, bare prefix redirect, and transparent search fallback', async t => {
  // 1. renderIndexHtml rewrites relative Vite assets & injects <meta name="base-path">
  const sampleHtml = '<html><head><meta name="base-path" content="/" /><script src="./assets/app.js"></script><link href="./assets/app.css"></head></html>'
  const rendered = renderIndexHtml(sampleHtml, '/folio')
  assert.ok(rendered.includes('<meta name="base-path" content="/folio/" />'))
  assert.ok(rendered.includes('src="/folio/assets/app.js"'))
  assert.ok(rendered.includes('href="/folio/assets/app.css"'))

  // 2. Failing primary search backend transparently degrades to PostgreSQL fallback (HTTP 200, degraded: true)
  const brokenSearch: FolioSearch = {
    configured: true,
    semanticEnabled: false,
    search: async () => { throw new SearchUnavailableError(new Error('Meilisearch restarting')) },
    reindexAll: async () => undefined,
    putDocuments: async () => undefined,
    removeDocuments: async () => undefined,
    removeDocumentsForSpace: async () => undefined,
    putSpaces: async () => undefined,
    removeSpaces: async () => undefined,
    putComments: async () => undefined,
    removeCommentsForDocument: async () => undefined,
    removeCommentsForSpace: async () => undefined,
    putOrgs: async () => undefined,
    removeOrgs: async () => undefined,
  }

  const harness = await createTestHarness({
    basePath: '/folio',
    site: 'http://127.0.0.1:3000/folio',
    searchOverride: brokenSearch,
  })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada' })
  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }
  })

  // Bare prefix redirects 308 -> /folio/
  const bare = await app.inject({ method: 'GET', url: '/folio?from=test' })
  assert.equal(bare.statusCode, 308)
  assert.equal(bare.headers.location, '/folio/?from=test')

  // Outside prefix returns 404
  assert.equal((await app.inject({ method: 'GET', url: '/health' })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: '/folio/health' })).statusCode, 200)

  // /llms.txt is public and documents MCP & REST without exposing private data
  const llms = await app.inject({ method: 'GET', url: '/folio/llms.txt' })
  assert.equal(llms.statusCode, 200)
  assert.ok(llms.body.includes('/folio/mcp'))
  assert.ok(llms.body.includes('patch_document'))
  assert.ok(llms.body.includes('GET /api/docs/:id'))
  assert.ok(llms.body.includes('doc.review'))

  const loginRes = await app.inject({
    method: 'POST',
    url: `/folio${PASSWORD_SESSION_PATH}`,
    payload: { username: 'ada', password: 'Password123!' },
  })
  const cookie = extractSessionCookie(loginRes.headers)

  const org = (await app.inject({ method: 'GET', url: `/folio${ORG_PATH}`, headers: { cookie } })).json<OrgTreeView>()
  const sp = (await app.inject({
    method: 'POST',
    url: `/folio${SPACES_PATH}`,
    headers: { cookie },
    payload: { name: 'Resilience Wiki', orgNodeId: org.rootId },
  })).json<SpaceSummary>()

  const doc = (await app.inject({
    method: 'POST',
    url: `/folio${DOCS_PATH}`,
    headers: { cookie },
    payload: { spaceId: sp.id, title: 'Outage Playbook', markdown: '# Outage Playbook\nGraceful degradation keeps search working.' },
  })).json<DocumentDetail>()

  const searchRes = await app.inject({
    method: 'GET',
    url: `/folio${SEARCH_PATH}?q=Playbook`,
    headers: { cookie },
  })
  assert.equal(searchRes.statusCode, 200)
  const searchData = searchRes.json<SearchResults>()
  assert.equal(searchData.degraded, true)
  assert.ok(searchData.hits.some(h => h.id === doc.id))

  const statusRes = await app.inject({ method: 'GET', url: `/folio${SEARCH_PATH}/status`, headers: { cookie } })
  assert.equal(statusRes.statusCode, 200)
  assert.equal(statusRes.json<{ configured: boolean; indexing: boolean }>().configured, true)
})

test('MCP Origin enforcement on Bearer requests, missing-scope detail, and expanded tools (tree, patch, comments, versions)', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada' })
  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }
  })

  const loginRes = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'ada', password: 'Password123!' },
  })
  const cookie = extractSessionCookie(loginRes.headers)

  // Create read-only PAT (missing docs:write) and full PAT
  const roPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie },
    payload: { name: 'ReadOnly MCP', permissions: { docs: 'read', spaces: 'read' } },
  })).json<CreatedTokenResponse>().secret

  const rwPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie },
    payload: { name: 'Full MCP', permissions: { docs: 'write', spaces: 'write', comments: 'write', versions: 'read' } },
  })).json<CreatedTokenResponse>().secret

  const mcpCall = async (token: string, name: string, args: Record<string, unknown>, origin?: string) => {
    const res = await app.inject({
      method: 'POST',
      url: '/mcp',
      headers: {
        authorization: `Bearer ${token}`,
        accept: 'application/json, text/event-stream',
        ...(origin && { origin }),
      },
      payload: {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name, arguments: args },
      },
    })
    return res
  }

  // 1. Cross-origin Origin header rejected even with valid Bearer PAT (MCP DNS-rebinding protection)
  const badOrigin = await mcpCall(rwPat, 'whoami', {}, 'https://attacker.example')
  assert.equal(badOrigin.statusCode, 403)

  // 2. Setup space + doc via MCP
  const org = (await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie } })).json<OrgTreeView>()
  const createSpaceRes = await mcpCall(rwPat, 'create_space', { name: 'Agent Space', orgNodeId: org.rootId })
  assert.equal(createSpaceRes.statusCode, 200)
  const space = JSON.parse(createSpaceRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as SpaceSummary

  // 3. Missing scope reports exact missing scope + /settings link
  const deniedCreate = await mcpCall(roPat, 'create_document', { spaceId: space.id, title: 'Blocked', markdown: 'hi' })
  assert.equal(deniedCreate.statusCode, 200)
  const deniedPayload = deniedCreate.json<{ result: { isError: boolean; content: [{ text: string }] } }>().result
  assert.equal(deniedPayload.isError, true)
  assert.ok(deniedPayload.content[0].text.includes('docs:write'))
  assert.ok(deniedPayload.content[0].text.includes('/settings'))

  // 4. Create, list_documents, get_space_tree, search_documents (flat snippet), read_document (section), patch_document, comments
  const createdDocRes = await mcpCall(rwPat, 'create_document', {
    spaceId: space.id,
    title: 'Spec',
    markdown: '# Spec\n\n## Alpha\n\nAlpha line\n\n## Beta\n\nBeta line',
  })
  const createdDoc = JSON.parse(createdDocRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { id: string }

  const listDocsRes = await mcpCall(rwPat, 'list_documents', { view: 'recent', limit: 10 })
  const listedDocs = JSON.parse(listDocsRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { documents: Array<{ id: string }> }
  assert.ok(listedDocs.documents.some(d => d.id === createdDoc.id))

  const searchRes = await mcpCall(rwPat, 'search_documents', { query: 'Alpha line' })
  const searched = JSON.parse(searchRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { hits: Array<{ id: string; snippet: unknown; headings?: string[] }> }
  const searchHit = searched.hits.find(h => h.id === createdDoc.id)
  assert.ok(searchHit)
  assert.equal(typeof searchHit.snippet, 'string')
  assert.ok(searchHit.headings?.includes('Alpha'))

  const sectionRes = await mcpCall(rwPat, 'read_document', { id: createdDoc.id, section: 'Beta' })
  const sectionDoc = JSON.parse(sectionRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { matchedSection?: string; markdown: string }
  assert.equal(sectionDoc.matchedSection, 'Beta')
  assert.ok(sectionDoc.markdown.includes('Beta line'))
  assert.equal(sectionDoc.markdown.includes('Alpha line'), false)

  const treeRes = await mcpCall(rwPat, 'get_space_tree', { spaceId: space.id })
  const tree = JSON.parse(treeRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { tree: Array<{ id: string }> }
  assert.ok(tree.tree.some(n => n.id === createdDoc.id))

  const patchRes = await mcpCall(rwPat, 'patch_document', {
    id: createdDoc.id,
    patch: '*** Begin Patch\n@@ ## Alpha\n ## Alpha\n \n-Alpha line\n+Alpha updated\n*** End Patch',
    createSnapshot: true,
    changeSummary: 'Surgical patch via MCP',
  })
  assert.equal(patchRes.statusCode, 200)
  const patchPayload = patchRes.json<{ result: { isError?: boolean; content: [{ text: string }] } }>().result
  assert.equal(patchPayload.isError, undefined)
  const patchSummary = JSON.parse(patchPayload.content[0].text) as { ok: boolean; hunksApplied: number; yjsEpoch: number }
  assert.equal(patchSummary.ok, true)
  assert.equal(patchSummary.hunksApplied, 1)
  assert.ok(patchSummary.yjsEpoch >= 2)

  const readAfter = (await app.inject({ method: 'GET', url: `${DOCS_PATH}/${createdDoc.id}`, headers: { cookie } })).json<DocumentDetail>()
  assert.ok(readAfter.markdown.includes('Alpha updated'))
  assert.ok(readAfter.markdown.includes('Beta line'))

  const addCommentRes = await mcpCall(rwPat, 'add_document_comment', { id: createdDoc.id, body: 'Looks solid!' })
  const thread = JSON.parse(addCommentRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { id: string }

  const replyRes = await mcpCall(rwPat, 'reply_to_comment', { id: createdDoc.id, threadId: thread.id, body: 'Agreed.' })
  assert.equal(replyRes.json<{ result: { isError?: boolean } }>().result.isError, undefined)

  const listCommentsRes = await mcpCall(rwPat, 'list_document_comments', { id: createdDoc.id })
  const listed = JSON.parse(listCommentsRes.json<{ result: { content: [{ text: string }] } }>().result.content[0].text) as { threads: Array<{ id: string; messages: unknown[] }> }
  assert.equal(listed.threads[0]?.messages.length, 2)

  const resolveRes = await mcpCall(rwPat, 'resolve_comment', { id: createdDoc.id, threadId: thread.id, status: 'resolved' })
  assert.equal(resolveRes.json<{ result: { isError?: boolean } }>().result.isError, undefined)
})

test('DocCommenter Yjs server validation allows tracked suggestions & comments while blocking canonical edits', () => {
  const base = new Y.Doc()
  const frag = base.getXmlFragment('prosemirror')
  const para = new Y.XmlElement('paragraph')
  const text = new Y.XmlText()
  text.insert(0, 'Hello world!')
  para.insert(0, [text])
  frag.insert(0, [para])

  const cloneFromBase = () => {
    const d = new Y.Doc()
    Y.applyUpdate(d, Y.encodeStateAsUpdate(base))
    return d
  }

  // 1. Adding suggestion_insert mark is ALLOWED for canSuggest
  const d1 = cloneFromBase()
  const sv1 = Y.encodeStateVector(d1)
  const p1 = d1.getXmlFragment('prosemirror').get(0) as Y.XmlElement
  const t1 = p1.get(0) as Y.XmlText
  t1.insert(6, 'brave ', { suggestion_insert: { id: 's1', authorName: 'Reviewer' } })
  const u1 = Y.encodeStateAsUpdate(d1, sv1)
  assert.equal(isAllowedNonWriterUpdate(base, u1, { canSuggest: true, canComment: true }), true)
  assert.equal(isAllowedNonWriterUpdate(base, u1, { canSuggest: false, canComment: true }), false)

  // 2. Marking existing text with suggestion_delete is ALLOWED for canSuggest
  const d2 = cloneFromBase()
  const sv2 = Y.encodeStateVector(d2)
  const p2 = d2.getXmlFragment('prosemirror').get(0) as Y.XmlElement
  const t2 = p2.get(0) as Y.XmlText
  t2.format(6, 5, { suggestion_delete: { id: 's2', authorName: 'Reviewer' } })
  const u2 = Y.encodeStateAsUpdate(d2, sv2)
  assert.equal(isAllowedNonWriterUpdate(base, u2, { canSuggest: true, canComment: true }), true)

  // Overlapping marks from the real y-prosemirror binding include hashes.
  // A prefix that would not decode as the corresponding mark is insufficient.
  for (const [mark, allowed] of [['suggestion_insert--FwnSOlzm', true], ['suggestion_insert--unknown', false]] as const) {
    const draft = cloneFromBase()
    const paragraph = draft.getXmlFragment('prosemirror').get(0) as Y.XmlElement
    const text = paragraph.get(0) as Y.XmlText
    text.insert(6, 'new ', { [mark]: { id: 'insert' } })
    text.format(0, 5, { 'suggestion_delete--Zx31/ab=': { id: 'delete' } })
    const update = Y.encodeStateAsUpdate(draft, Y.encodeStateVector(base))
    assert.equal(isAllowedNonWriterUpdate(base, update, { canSuggest: true, canComment: true }), allowed)
    assert.equal(isAllowedNonWriterUpdate(base, update, { canSuggest: false, canComment: true }), false)
    draft.destroy()
  }

  // 3. Updating markora-comments Y.Map is ALLOWED for canComment
  const d3 = cloneFromBase()
  const sv3 = Y.encodeStateVector(d3)
  d3.getMap('markora-comments').set('t_1', { id: 't_1', status: 'open' })
  const u3 = Y.encodeStateAsUpdate(d3, sv3)
  assert.equal(isAllowedNonWriterUpdate(base, u3, { canSuggest: false, canComment: true }), true)
  assert.equal(isAllowedNonWriterUpdate(base, u3, { canSuggest: false, canComment: false }), false)

  // 4. Editing canonical text without suggestion_insert mark is REJECTED
  const d4 = cloneFromBase()
  const sv4 = Y.encodeStateVector(d4)
  const p4 = d4.getXmlFragment('prosemirror').get(0) as Y.XmlElement
  const t4 = p4.get(0) as Y.XmlText
  t4.insert(0, 'HACKED ')
  const u4 = Y.encodeStateAsUpdate(d4, sv4)
  assert.equal(isAllowedNonWriterUpdate(base, u4, { canSuggest: true, canComment: true }), false)

  // 5. Attempting to accept an existing suggestion (stripping suggestion_insert mark) is REJECTED
  Y.applyUpdate(base, u1) // base now has 'brave ' as a pending suggestion_insert
  const d5 = cloneFromBase()
  const sv5 = Y.encodeStateVector(d5)
  const p5 = d5.getXmlFragment('prosemirror').get(0) as Y.XmlElement
  const t5 = p5.get(0) as Y.XmlText
  t5.format(6, 6, { suggestion_insert: null })
  const u5 = Y.encodeStateAsUpdate(d5, sv5)
  assert.equal(isAllowedNonWriterUpdate(base, u5, { canSuggest: true, canComment: true }), false)

  base.destroy(); d1.destroy(); d2.destroy(); d3.destroy(); d4.destroy(); d5.destroy()
})

test('plugin list-hook dedupe prevents plugins from hijacking built-in host routes', () => {
  const hostPluginsRoute = { path: '/plugins', element: 'HOST_PLUGINS' }
  const hostHomeRoute = { path: '/', element: 'HOST_HOME' }
  const base = [hostPluginsRoute, hostHomeRoute]
  const hijacked = [
    { path: '/plugins', element: 'EVIL_HIJACK' },
    { path: '/custom', element: 'PLUGIN_ROUTE' },
    hostPluginsRoute,
    hostHomeRoute,
  ]
  const result = dedupeListResult('router.routes', hijacked, base)
  assert.equal(result.find(r => r.path === '/plugins')?.element, 'HOST_PLUGINS')
  assert.equal(result.find(r => r.path === '/custom')?.element, 'PLUGIN_ROUTE')
  assert.equal(result.length, 3)
})
