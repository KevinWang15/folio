import assert from 'node:assert/strict'
import test from 'node:test'
import { DOCS_PATH, docExportPath, docSharesPath, type CreatedShareLinkResponse, type DocumentDetail } from '#shared/documents.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { sanitizeExportHtml } from '../backend/lib/sanitizeHtml.ts'
import { createTestHarness, json, openShare, type TestHarness } from './helpers.ts'

async function exportFixture(harness: TestHarness, markdown: string) {
  const { app } = harness.folio
  const { cookie } = await harness.user('alice')
  const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie } }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie }, payload: { spaceId: space.id, title: 'Quantum Architecture RFC', markdown },
  }), 201)
  return { cookie, page }
}

test('sanitizeExportHtml blocks HTML5 /-delimited XSS and out-of-range numeric entities', () => {
  const clean = sanitizeExportHtml([
    '<div><img/src=x/onerror=alert(1)></div>',
    '<div><details/open/ontoggle=alert(1)>hi</details></div>',
    '<a/href=javascript:alert(1)>click</a>',
    '<a href="&#9999999;">bad-entity</a>',
    '<a href="&#x6a;&#x61;vascript:alert(1)">hex-js</a>',
    '<script/src=https://evil.test/x.js></script>',
    '<a href="https://example.com/ok">ok</a>',
  ].join('\n'))
  assert.doesNotMatch(clean, /onerror/i)
  assert.doesNotMatch(clean, /ontoggle/i)
  assert.doesNotMatch(clean, /javascript:/i)
  assert.doesNotMatch(clean, /<script/i)
  assert.match(clean, /href="https:\/\/example\.com\/ok"/)
})

test('HTML export strips scripts and runs under a sandboxing CSP', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const markdown = '# Heading\n\n<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">\n\n<a href="javascript:alert(3)">BadLink</a>\n\n[Click](javascript:alert(4))\n\nSafe text.'
  const { cookie, page } = await exportFixture(harness, markdown)
  const exported = await harness.folio.app.inject({ url: `${docExportPath(page.id)}?format=html`, headers: { cookie } })
  assert.equal(exported.statusCode, 200)
  assert.doesNotMatch(exported.body, /<script>/)
  assert.doesNotMatch(exported.body, /onerror=/)
  assert.doesNotMatch(exported.body, /javascript:/)
  assert.match(exported.body, /Safe text\./)
  assert.match(String(exported.headers['content-security-policy']), /default-src 'none'/)
  assert.match(String(exported.headers['content-security-policy']), /sandbox/)
})

test('Markdown export carries the title', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { cookie, page } = await exportFixture(harness, 'Initial draft.')
  const exported = await harness.folio.app.inject({ url: `${docExportPath(page.id)}?format=md`, headers: { cookie } })
  assert.equal(exported.statusCode, 200)
  assert.match(exported.body, /Quantum Architecture RFC/)
})

test('a share link that allows export downloads HTML with its CSP inside the file', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie, page } = await exportFixture(harness, 'Shared text.')
  const { token } = json<CreatedShareLinkResponse>(await app.inject({
    method: 'POST', url: docSharesPath(page.id), headers: { cookie }, payload: { role: 'viewer', accessScope: 'anyone', allowExport: true },
  }), 201)
  const session = await openShare(app, token)
  const exported = await app.inject({ url: `${docExportPath(page.id)}?format=html&shareRef=${session.ref}`, headers: { cookie: session.cookie } })
  assert.equal(exported.statusCode, 200)
  assert.match(exported.body, /http-equiv="Content-Security-Policy"/)
})
