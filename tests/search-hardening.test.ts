import assert from 'node:assert/strict'
import test from 'node:test'
import { DOCS_PATH, docPath, type DocumentDetail } from '#shared/documents.ts'
import { extractMarkdownSection } from '#shared/markdown.ts'
import { SEARCH_PATH, type SearchResults } from '#shared/search.ts'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { defaultQueryPrefixForModel } from '../backend/config.ts'
import { chunkMarkdownForEmbedding, chunkTextForEmbedding, estimateTokens, toCommentRecord, toRuns, type FolioSearch } from '../backend/search/index.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('chunkTextForEmbedding, chunkMarkdownForEmbedding, extractMarkdownSection, and defaultQueryPrefixForModel', () => {
  const short = chunkTextForEmbedding('Title', 'Engineering', 'Short body.')
  assert.equal(short.length, 1)
  assert.ok(short[0]!.includes('Short body.'))

  const sections = Array.from({ length: 24 }, (_, i) => `## Section ${i + 1}\n\n${'word '.repeat(260)}`).join('\n\n')
  const chunks = chunkTextForEmbedding('Long Architecture RFC', 'Engineering / Core', sections)
  assert.ok(chunks.length >= 2 && chunks.length <= 16)
  for (const chunk of chunks) {
    assert.ok(chunk.includes('Long Architecture RFC'))
    assert.ok(chunk.length > 0)
  }

  // Section-aware Markdown chunking keeps active heading breadcrumbs and ignores `#` inside code fences
  const richMd = [
    '# Release Pipeline',
    '',
    '## Overview',
    'Intro text '.repeat(90),
    '',
    '## Rollback Gates',
    '```bash',
    '# Not a heading inside fence',
    'echo ok',
    '```',
    '',
    '### Latency Threshold',
    'Auto-rollback triggers when p99 exceeds 450ms for 3 consecutive minutes. '.repeat(25),
  ].join('\n')
  const mdChunks = chunkMarkdownForEmbedding('Release Pipeline', 'Engineering', richMd)
  assert.ok(mdChunks.some(c => c.includes('Section: Release Pipeline > Rollback Gates > Latency Threshold')))
  assert.equal(mdChunks.some(c => c.includes('Not a heading inside fence >')), false)

  // extractMarkdownSection pulls nested subsections cleanly and skips fenced `#` comments
  const extracted = extractMarkdownSection(richMd, 'Rollback Gates')
  assert.ok(extracted)
  assert.equal(extracted.heading, 'Rollback Gates')
  assert.ok(extracted.content.includes('### Latency Threshold'))
  assert.ok(extracted.content.includes('450ms'))
  assert.equal(extractMarkdownSection(richMd, 'Not a heading inside fence'), null)

  // Auto query prefixes for asymmetric multilingual embedding families
  assert.ok(defaultQueryPrefixForModel('Qwen3-Embedding-8B').startsWith('Instruct:'))
  assert.equal(defaultQueryPrefixForModel('intfloat/multilingual-e5-large'), 'query: ')
  assert.equal(defaultQueryPrefixForModel('bge-m3-int8'), '')
})

test('chunks fit bge-m3\'s 512-token input in Chinese and Japanese too', () => {
  // Estimates err high against the model's tokenizer (English 4.3, Chinese 1.6, Japanese 2.0 characters a token).
  assert.ok(estimateTokens('新员工入职指南与协作规范') >= 12 * 0.62)
  assert.ok(estimateTokens('Folio is a collaborative Markdown document') <= 43 / 3)
  const zh = Array.from({ length: 12 }, (_, i) => `## 第${i + 1}节\n\n${'本节介绍团队协作的基本约定，包括代码评审、发布流程和值班安排。'.repeat(12)}`).join('\n\n')
  const ja = Array.from({ length: 6 }, () => 'チームでの協力の基本的なルールとコードレビューの流れを説明します。'.repeat(40)).join('\n\n')
  for (const chunks of [chunkMarkdownForEmbedding('协作规范', '公司手册', zh), chunkTextForEmbedding('協力のルール', 'ハンドブック', ja)]) {
    assert.ok(chunks.length >= 2)
    for (const chunk of chunks) assert.ok(estimateTokens(chunk) <= 512, `a chunk of about ${estimateTokens(chunk)} tokens would be cut off`)
  }
  // A 1,400-character Chinese chunk, as the old character budget allowed, would not have fit.
  assert.ok(estimateTokens('协'.repeat(1400)) > 512)
})

test('highlights stop at the match in Chinese and Japanese, and grow to whole words elsewhere', () => {
  const mark = (text: string) => text.replace(/\[(.*?)\]/g, '\u0002$1\u0003')
  const matched = (formatted: string) => toRuns(mark(formatted)).filter(run => run.match).map(run => run.text)
  assert.deepEqual(matched('员工每周可申请两天[远程]办公，需提前审批'), ['远程'])
  assert.deepEqual(matched('リモート[勤務]について'), ['勤務'])
  assert.deepEqual(matched('real-time colla[bor]ation tools'), ['collaboration'])
})

test('a comment thread is found by its own words, not its page\'s title', () => {
  const record = toCommentRecord({
    id: 't1', documentId: 'd1', spaceId: 's1', orgNodeId: null, ownerId: 'u1', trashed: false,
    documentTitle: 'Release Pipeline', spaceName: 'Engineering', quoteText: 'p99 exceeds 450ms',
    bodies: ['Should this be **400ms**?'], authors: ['Ada'], updatedAt: '2026-12-29T00:00:00.000Z',
  } as Parameters<typeof toCommentRecord>[0])
  assert.equal(record.title, 'p99 exceeds 450ms')
  assert.doesNotMatch(`${record.title} ${record.headings.join(' ')} ${record.body}`, /Release Pipeline/)
  assert.equal(record.documentTitle, 'Release Pipeline')
})

test('PostgreSQL fallback search respects RBAC and hides trashed/private docs', async t => {
  const harness = await createTestHarness({ meilisearch: null })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice' })
  await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob' })

  const login = async (username: string) =>
    extractSessionCookie(
      (await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username, password: 'Password123!' } })).headers,
    )
  const aliceCookie = await login('alice')
  const bobCookie = await login('bob')

  const alicePersonal = (await app.inject({ method: 'GET', url: `${SPACES_PATH}/personal`, headers: { cookie: aliceCookie } })).json<SpaceSummary>()
  const secretDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: aliceCookie },
    payload: { spaceId: alicePersonal.id, title: 'Quantum Roadmap 2027', markdown: 'Confidential photonic interconnect milestones.' },
  })).json<DocumentDetail>()

  // Alice finds her own doc via PostgreSQL fallback search (including multi-token non-adjacent terms!)
  const aliceHits = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=${encodeURIComponent('Quantum milestones')}`,
    headers: { cookie: aliceCookie },
  })).json<SearchResults>()
  assert.equal(aliceHits.hits.some(h => h.id === secretDoc.id), true)

  // Bob CANNOT see Alice's private doc
  const bobHits = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=Quantum`,
    headers: { cookie: bobCookie },
  })).json<SearchResults>()
  assert.equal(bobHits.hits.some(h => h.id === secretDoc.id), false)

  // Trashing the doc removes it from Alice's search immediately
  await app.inject({ method: 'DELETE', url: docPath(secretDoc.id), headers: { cookie: aliceCookie } })
  const afterTrash = (await app.inject({
    method: 'GET',
    url: `${SEARCH_PATH}?q=Quantum`,
    headers: { cookie: aliceCookie },
  })).json<SearchResults>()
  assert.equal(afterTrash.hits.some(h => h.id === secretDoc.id), false)
})

test('defense-in-depth search hydration drops stale, trashed, or unauthorized hits from search backend', async t => {
  const staleHits: SearchResults['hits'] = []
  const fakeSearch: FolioSearch = {
    configured: true,
    semanticEnabled: false,
    vectorsIncomplete: false,
    embeddingsAvailable: async () => false,
    async search(query, _access) {
      return {
        query,
        semanticEnabled: false,
        availableTypes: ['document', 'space', 'comment', 'org'],
        hits: staleHits,
      }
    },
    async reindexAll() {},
    async putDocuments() {},
    async removeDocuments() {},
    async removeDocumentsForSpace() {},
    async putSpaces() {},
    async removeSpaces() {},
    async putComments() {},
    async removeCommentsForDocument() {},
    async removeCommentsForSpace() {},
    async putOrgs() {},
    async removeOrgs() {},
  }

  const harness = await createTestHarness({ searchOverride: fakeSearch })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice' })
  await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob' })

  const login = async (username: string) =>
    extractSessionCookie(
      (await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username, password: 'Password123!' } })).headers,
    )
  const aliceCookie = await login('alice')
  const bobCookie = await login('bob')

  const alicePersonal = (await app.inject({ method: 'GET', url: `${SPACES_PATH}/personal`, headers: { cookie: aliceCookie } })).json<SpaceSummary>()
  const doc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: aliceCookie },
    payload: { spaceId: alicePersonal.id, title: 'Live Title', markdown: 'Content' },
  })).json<DocumentDetail>()

  // Simulate a stale search index returning Alice's private doc + a deleted UUID to Bob
  staleHits.push(
    {
      kind: 'document',
      id: doc.id,
      title: 'Stale Old Title',
      titleHighlight: [{ text: 'Stale Old Title', match: true }],
      snippet: [{ text: 'Content', match: false }],
      url: `/docs/${doc.id}`,
    },
    {
      kind: 'document',
      id: '00000000-0000-4000-8000-000000000099',
      title: 'Deleted Ghost Doc',
      titleHighlight: [{ text: 'Deleted Ghost Doc', match: true }],
      snippet: [],
      url: '/docs/00000000-0000-4000-8000-000000000099',
    },
  )

  // Bob sees ZERO hits because hydration re-verifies RBAC & live rows against PostgreSQL
  const bobRes = (await app.inject({ method: 'GET', url: `${SEARCH_PATH}?q=stale`, headers: { cookie: bobCookie } })).json<SearchResults>()
  assert.equal(bobRes.hits.length, 0)

  // Alice sees her live doc with refreshed live title, and the ghost deleted doc is stripped
  const aliceRes = (await app.inject({ method: 'GET', url: `${SEARCH_PATH}?q=stale`, headers: { cookie: aliceCookie } })).json<SearchResults>()
  assert.equal(aliceRes.hits.length, 1)
  assert.equal(aliceRes.hits[0]!.id, doc.id)
  assert.equal(aliceRes.hits[0]!.title, 'Live Title')
})
