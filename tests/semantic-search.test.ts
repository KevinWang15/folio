import '../backend/env.ts'
import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { createServer } from 'node:http'
import test from 'node:test'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { createEmbedder } from '../backend/search/embeddings.ts'
import { createFolioSearch } from '../backend/search/index.ts'
import { ORG_PATH, type OrgTreeView } from '../shared/access.ts'
import { DOCS_PATH, type DocumentDetail } from '../shared/documents.ts'
import { SEARCH_PATH, type SearchResults } from '../shared/search.ts'
import { PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

const MEILI_URL = process.env.MEILI_URL ?? 'http://127.0.0.1:7701'
const MEILI_API_KEY = process.env.MEILI_API_KEY ?? 'folio-development-master-key'

/**
 * Deterministic multilingual mock embedding vector generator:
 * Maps English "remote work reimbursement" and Chinese "远程办公与报销" to the same dense
 * semantic subspace, while mapping unrelated text to an orthogonal axis.
 */
function vectorFor(text: string): number[] {
  const lower = text.toLowerCase()
  if (/remote|reimburse|远程办公|报销/.test(lower)) return [0.98, 0.14, 0.08, 0.05]
  if (/kubernetes|deploy|部署|容器/.test(lower)) return [0.05, 0.98, 0.14, 0.08]
  return [0.05, 0.08, 0.98, 0.14]
}

test('cross-language semantic search retrieves Chinese docs from English query with RBAC + graceful fallback', async t => {
  let failEmbedder = false

  const mockEmbedderServer = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (failEmbedder) {
      res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'embedder down' }))
      return
    }
    const parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string[] }
    const data = parsed.input.map((text, index) => ({ index, embedding: vectorFor(text) }))
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data }))
  })

  await new Promise<void>(resolve => mockEmbedderServer.listen(0, '127.0.0.1', () => resolve()))
  const addr = mockEmbedderServer.address()
  assert.ok(addr && typeof addr === 'object')

  const embedder = createEmbedder({
    url: new URL(`http://127.0.0.1:${addr.port}/v1/embeddings`),
    model: 'bge-m3-mock',
    queryPrefix: '',
    dimensions: 4,
    semanticRatio: 0.6,
    minSimilarity: 0.55,
    semanticSpread: 0.1,
    distribution: { mean: 0.74, sigma: 0.06 },
    queryTimeoutMs: 2000,
  })

  const indexName = `folio_sem_${randomBytes(4).toString('hex')}`
  const search = createFolioSearch({ url: MEILI_URL, apiKey: MEILI_API_KEY, index: indexName, embedder })
  const harness = await createTestHarness({ searchOverride: search })

  t.after(async () => {
    await harness.close()
    await new Promise<void>(resolve => mockEmbedderServer.close(() => resolve()))
    await fetch(`${MEILI_URL}/indexes/${indexName}`, {
      method: 'DELETE',
      headers: { Authorization: `Bearer ${MEILI_API_KEY}` },
    }).catch(() => undefined)
  })

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Admin' })
  await accounts.setPassword({ username: 'sam', password: 'Password123!', name: 'Sam Outsider' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }
  })

  const login = async (username: string) => {
    const res = await app.inject({
      method: 'POST',
      url: PASSWORD_SESSION_PATH,
      payload: { username, password: 'Password123!' },
    })
    return extractSessionCookie(res.headers)
  }

  const adaCookie = await login('ada')
  const samCookie = await login('sam')

  const orgTree = (await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie: adaCookie } })).json<OrgTreeView>()
  const hrOrg = (await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adaCookie },
    payload: { parentId: orgTree.rootId, name: 'PeopleOps' },
  })).json<OrgTreeView>().nodes.find(n => n.name === 'PeopleOps')!

  const hrSpace = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'HR Policies', orgNodeId: hrOrg.id },
  })).json<SpaceSummary>()

  // Create a Chinese-only policy document (zero English words in title or body!)
  const zhDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: {
      spaceId: hrSpace.id,
      title: '员工远程办公与差旅报销规范',
      markdown: '员工每周可申请两天远程办公，办公设备与差旅报销请在每月二十五日前提交审批。',
    },
  })).json<DocumentDetail>()

  const enDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: { spaceId: hrSpace.id, title: 'Kubernetes deploy checklist', markdown: 'Roll out the new release to the cluster, then watch the error rate.' },
  })).json<DocumentDetail>()

  await folio.sync.reindexAll()
  assert.equal(search.semanticEnabled, true)
  assert.equal(search.vectorsIncomplete, false)
  const query = async (q: string, cookie = adaCookie) => (await app.inject({
    method: 'GET', url: `${SEARCH_PATH}?q=${encodeURIComponent(q)}`, headers: { cookie },
  })).json<SearchResults>()

  // Chinese query finds the English document by meaning alone.
  const zhToEn = await query('容器部署流程')
  assert.equal(zhToEn.hits[0]?.id, enDoc.id)
  assert.equal(zhToEn.hits[0]?.semanticMatch, true)

  // An unrelated query matches nothing: weak semantic neighbours are filtered out.
  assert.deepEqual((await query('banana smoothie recipe')).hits.map(h => h.title), [])

  // 1. English query retrieves Chinese document semantically for authorized admin!
  const crossLangRes = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=${encodeURIComponent('remote work reimbursement policy')}`,
    headers: { cookie: adaCookie },
  })).json<SearchResults>()

  assert.equal(crossLangRes.semanticEnabled, true)
  const hit = crossLangRes.hits.find(h => h.id === zhDoc.id)
  assert.ok(hit, 'Expected English query to recall Chinese remote work policy doc via hybrid vector search')
  assert.equal(hit.semanticMatch, true)

  // 2. Unauthorized user gets 0 hits even semantically (RBAC enforced inside Meilisearch filter!)
  const outsiderRes = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=${encodeURIComponent('remote work reimbursement policy')}`,
    headers: { cookie: samCookie },
  })).json<SearchResults>()
  assert.equal(outsiderRes.hits.some(h => h.id === zhDoc.id), false)

  // 3. Graceful degradation: when embedder goes down, lexical search STILL works with HTTP 200!
  failEmbedder = true
  const fallbackRes = await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=${encodeURIComponent('差旅报销')}`,
    headers: { cookie: adaCookie },
  })
  assert.equal(fallbackRes.statusCode, 200)
  assert.ok(fallbackRes.json<SearchResults>().hits.some(h => h.id === zhDoc.id))

  // A page written while the embedder is down is indexed without vectors (unchanged pages reuse cached
  // ones); once the embedder answers again, the reconcile tick fills them in.
  const lateDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: { spaceId: hrSpace.id, title: 'Deploy rollback runbook', markdown: 'How to roll a bad release back.' },
  })).json<DocumentDetail>()
  await folio.sync.reindexAll()
  assert.equal(search.vectorsIncomplete, true)
  await folio.sync.reconcileIfNeeded()
  assert.equal(search.vectorsIncomplete, true, 'no reindex while the embedder is still down')
  failEmbedder = false
  await folio.sync.reconcileIfNeeded()
  assert.equal(search.semanticEnabled, true)
  assert.equal(search.vectorsIncomplete, false)
  const repaired = await query('容器部署流程')
  assert.ok(repaired.hits.some(h => h.id === lateDoc.id && h.semanticMatch), 'the page written during the outage is found by meaning')
})
