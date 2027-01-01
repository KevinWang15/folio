import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

test('under a base path, the web app is served at the prefix with its slash', async t => {
  const frontendRoot = await mkdtemp(join(tmpdir(), 'folio-base-path-app-'))
  await writeFile(join(frontendRoot, 'index.html'), '<html><head><meta name="base-path" content="/" /></head><body></body></html>')
  const harness = await createTestHarness({ basePath: '/folio', site: 'http://127.0.0.1:3000/folio', frontendRoot })
  t.after(async () => { await harness.close(); await rm(frontendRoot, { recursive: true, force: true }) })
  const get = (url: string) => harness.folio.app.inject({ url })
  assert.equal((await get('/folio')).statusCode, 308)
  for (const url of ['/folio/', '/folio/docs/some-page']) {
    const page = await get(url)
    assert.equal(page.statusCode, 200, url)
    assert.ok(page.body.includes('<meta name="base-path" content="/folio/" />'), url)
  }
})
