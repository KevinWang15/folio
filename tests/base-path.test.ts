import assert from 'node:assert/strict'
import test from 'node:test'
import { renderIndexHtml } from '../backend/app.ts'
import { createTestHarness } from './helpers.ts'

test('the app shell points its assets and base path at the prefix', () => {
  const html = '<html><head><meta name="base-path" content="/" /><script src="./assets/app.js"></script><link href="./assets/app.css"></head></html>'
  const rendered = renderIndexHtml(html, '/folio')
  assert.ok(rendered.includes('<meta name="base-path" content="/folio/" />'))
  assert.ok(rendered.includes('src="/folio/assets/app.js"'))
  assert.ok(rendered.includes('href="/folio/assets/app.css"'))
})

test('under a base path, Folio answers only below the prefix and links there', async t => {
  const harness = await createTestHarness({ basePath: '/folio', site: 'http://127.0.0.1:3000/folio' })
  t.after(() => harness.close())
  const get = (url: string) => harness.folio.app.inject({ url })
  const bare = await get('/folio?from=test')
  assert.equal(bare.statusCode, 308)
  assert.equal(bare.headers.location, '/folio/?from=test')
  assert.equal((await get('/health')).statusCode, 404)
  assert.equal((await get('/folio/health')).statusCode, 200)
  const llms = await get('/folio/llms.txt')
  assert.equal(llms.statusCode, 200)
  assert.ok(llms.body.includes('/folio/mcp'))
  assert.match(llms.body, /\]\(https?:\/\/[^)]*\/folio\/help\/api\.md\)/)
  assert.equal((await get('/folio/help/api.md')).statusCode, 200)
})
