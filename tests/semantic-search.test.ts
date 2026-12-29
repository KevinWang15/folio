import assert from 'node:assert/strict'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import test from 'node:test'
import { DOCS_PATH, type DocumentDetail } from '#shared/documents.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { defaultQueryPrefixForModel } from '../backend/config.ts'
import { chunkMarkdownForEmbedding, chunkTextForEmbedding, estimateTokens } from '../backend/search/index.ts'
import { createTestHarness, json, privateSpace } from './helpers.ts'

test('long pages split into several chunks, each with the page title', () => {
  const short = chunkTextForEmbedding('Title', 'Engineering', 'Short body.')
  assert.equal(short.length, 1)
  assert.match(short[0]!, /Short body\./)
  const sections = Array.from({ length: 24 }, (_, i) => `## Section ${i + 1}\n\n${'word '.repeat(260)}`).join('\n\n')
  const chunks = chunkTextForEmbedding('Long Architecture RFC', 'Engineering / Core', sections)
  assert.ok(chunks.length >= 2 && chunks.length <= 16)
  for (const chunk of chunks) assert.match(chunk, /Long Architecture RFC/)
})

test('Markdown chunks name their section path and ignore # lines in code', () => {
  const markdown = [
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
  const chunks = chunkMarkdownForEmbedding('Release Pipeline', 'Engineering', markdown)
  assert.ok(chunks.some(c => c.includes('Section: Release Pipeline > Rollback Gates > Latency Threshold')))
  assert.equal(chunks.some(c => c.includes('Not a heading inside fence >')), false)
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
})

test('asymmetric multilingual embedding models get their query prefix', () => {
  assert.match(defaultQueryPrefixForModel('Qwen3-Embedding-8B'), /^Instruct:/)
  assert.equal(defaultQueryPrefixForModel('intfloat/multilingual-e5-large'), 'query: ')
  assert.equal(defaultQueryPrefixForModel('bge-m3-int8'), '')
})

/** Puts remote work and expenses in one direction, deployment in another and everything else in a third, in any language. */
function vectorFor(text: string): number[] {
  const lower = text.toLowerCase()
  if (/remote|reimburse|远程办公|报销/.test(lower)) return [0.98, 0.14, 0.08, 0.05]
  if (/kubernetes|deploy|部署|容器/.test(lower)) return [0.05, 0.98, 0.14, 0.08]
  return [0.05, 0.08, 0.98, 0.14]
}

test('semantic search finds pages across languages for readers only, and recovers from an embedder outage', async t => {
  let embedderDown = false
  const embedder = createServer(async (req, res) => {
    if (req.method !== 'POST' || req.url !== '/v1/embeddings') {
      res.writeHead(404).end()
      return
    }
    const chunks: Buffer[] = []
    for await (const chunk of req) chunks.push(chunk as Buffer)
    if (embedderDown) {
      res.writeHead(503, { 'Content-Type': 'application/json' }).end(JSON.stringify({ error: 'embedder down' }))
      return
    }
    const { input } = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { input: string[] }
    res.writeHead(200, { 'Content-Type': 'application/json' }).end(JSON.stringify({ data: input.map((text, index) => ({ index, embedding: vectorFor(text) })) }))
  })
  await new Promise<void>(resolve => embedder.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise<void>(resolve => embedder.close(() => resolve())))
  const harness = await createTestHarness({
    meilisearch: true,
    embeddings: {
      url: new URL(`http://127.0.0.1:${(embedder.address() as AddressInfo).port}/v1/embeddings`),
      model: 'bge-m3-mock',
      queryPrefix: '',
      dimensions: 4,
      semanticRatio: 0.6,
      minSimilarity: 0.55,
      semanticSpread: 0.1,
      distribution: { mean: 0.74, sigma: 0.06 },
      queryTimeoutMs: 2000,
    },
  })
  t.after(() => harness.close())
  const { app, search, sync } = harness.folio
  const ada = await harness.user('ada', { admin: true })
  const sam = await harness.user('sam')
  const space = await privateSpace(app, ada.cookie, 'HR Policies')
  const create = async (title: string, markdown: string) => json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: ada.cookie }, payload: { spaceId: space.id, title, markdown },
  }), 201).id
  // No English word in the title or body.
  const policy = await create('员工远程办公与差旅报销规范', '员工每周可申请两天远程办公，办公设备与差旅报销请在每月二十五日前提交审批。')
  const checklist = await create('Kubernetes deploy checklist', 'Roll out the new release to the cluster, then watch the error rate.')
  const query = async (q: string, cookie = ada.cookie) =>
    json<SearchResults>(await app.inject({ url: searchPath({ q }), headers: { cookie } }))

  await sync.reindexAll()
  assert.equal(search.semanticEnabled, true)
  assert.equal(search.vectorsIncomplete, false)
  const deployment = await query('容器部署流程')
  assert.equal(deployment.hits[0]?.id, checklist)
  assert.equal(deployment.hits[0]?.semanticMatch, true)
  assert.deepEqual((await query('banana smoothie recipe')).hits.map(h => h.title), [], 'weak semantic neighbours are filtered out')
  const remote = await query('remote work reimbursement policy')
  assert.equal(remote.semanticEnabled, true)
  assert.equal(remote.hits.find(h => h.id === policy)?.semanticMatch, true)
  assert.equal((await query('remote work reimbursement policy', sam.cookie)).hits.some(h => h.id === policy), false)

  embedderDown = true
  assert.ok((await query('差旅报销')).hits.some(h => h.id === policy), 'keyword search keeps working')
  // A page written while the embedder is down goes into the index without vectors. Once the embedder
  // answers again, the reconcile tick fills them in.
  const runbook = await create('Deploy rollback runbook', 'How to roll a bad release back.')
  await sync.reindexAll()
  assert.equal(search.vectorsIncomplete, true)
  await sync.reconcileIfNeeded()
  assert.equal(search.vectorsIncomplete, true, 'no reindex while the embedder is still down')
  embedderDown = false
  await sync.reconcileIfNeeded()
  assert.equal(search.semanticEnabled, true)
  assert.equal(search.vectorsIncomplete, false)
  assert.ok((await query('容器部署流程')).hits.some(h => h.id === runbook && h.semanticMatch), 'the page written during the outage is found by meaning')
})
