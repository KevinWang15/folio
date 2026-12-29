import assert from 'node:assert/strict'
import test from 'node:test'
import { DOCS_PATH, docPath, type DocumentDetail } from '#shared/documents.ts'
import { SEARCH_PATH, searchPath, type SearchResults } from '#shared/search.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { SearchUnavailableError, toCommentRecord, toRuns } from '../backend/search/index.ts'
import { createTestHarness, json, searchStub, type TestHarness } from './helpers.ts'

async function personalPage(harness: TestHarness, cookie: string, title: string, markdown: string) {
  const { app } = harness.folio
  const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie } }))
  return json<DocumentDetail>(await app.inject({ method: 'POST', url: DOCS_PATH, headers: { cookie }, payload: { spaceId: space.id, title, markdown } }), 201)
}

const search = async (harness: TestHarness, cookie: string, q: string) =>
  json<SearchResults>(await harness.folio.app.inject({ url: searchPath({ q }), headers: { cookie } }))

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

test('Postgres search matches every word anywhere, and finds only readable pages outside Trash', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const alice = await harness.user('alice')
  const bob = await harness.user('bob')
  const page = await personalPage(harness, alice.cookie, 'Quantum Roadmap 2027', 'Confidential photonic interconnect milestones.')
  const found = async (cookie: string, q: string) => (await search(harness, cookie, q)).hits.some(h => h.id === page.id)
  assert.equal(await found(alice.cookie, 'Quantum milestones'), true)
  assert.equal(await found(bob.cookie, 'Quantum'), false)
  assert.equal((await harness.folio.app.inject({ method: 'DELETE', url: docPath(page.id), headers: { cookie: alice.cookie } })).statusCode, 204)
  assert.equal(await found(alice.cookie, 'Quantum'), false)
})

test('search hits are checked against the database, so stale, deleted and unreadable ones drop out', async t => {
  const hits: SearchResults['hits'] = []
  const harness = await createTestHarness({ searchOverride: searchStub(async query => ({ query, semanticEnabled: false, hits })) })
  t.after(() => harness.close())
  const alice = await harness.user('alice')
  const bob = await harness.user('bob')
  const page = await personalPage(harness, alice.cookie, 'Live Title', 'Content')
  const ghost = '00000000-0000-4000-8000-000000000099'
  hits.push(
    { kind: 'document', id: page.id, title: 'Stale Old Title', titleHighlight: [{ text: 'Stale Old Title', match: true }], snippet: [{ text: 'Content', match: false }], url: `/docs/${page.id}` },
    { kind: 'document', id: ghost, title: 'Deleted Ghost Doc', titleHighlight: [{ text: 'Deleted Ghost Doc', match: true }], snippet: [], url: `/docs/${ghost}` },
  )
  assert.deepEqual((await search(harness, bob.cookie, 'stale')).hits, [])
  const own = (await search(harness, alice.cookie, 'stale')).hits
  assert.deepEqual(own.map(h => [h.id, h.title]), [[page.id, 'Live Title']])
})

test('when the search backend is down, search answers from Postgres and says so', async t => {
  const harness = await createTestHarness({
    searchOverride: searchStub(async () => { throw new SearchUnavailableError(new Error('Meilisearch restarting')) }),
  })
  t.after(() => harness.close())
  const ada = await harness.user('ada', { admin: true })
  const page = await personalPage(harness, ada.cookie, 'Outage Playbook', 'Graceful degradation keeps search working.')
  const results = await search(harness, ada.cookie, 'Playbook')
  assert.equal(results.degraded, true)
  assert.ok(results.hits.some(h => h.id === page.id))
  const status = json<{ configured: boolean }>(await harness.folio.app.inject({ url: `${SEARCH_PATH}/status`, headers: { cookie: ada.cookie } }))
  assert.equal(status.configured, true)
})
