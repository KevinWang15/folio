import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { ASK_READ_TOOLS, askSystemPrompt } from '#shared/askSpec.ts'
import { FILE_SEGMENTS, folioPathKind, PAGE_SEGMENTS } from '#shared/sitePaths.ts'
import { SIGN_IN_PATH } from '#shared/session.ts'
import { desktopExports } from '../scripts/export-for-desktop.ts'
import { frontendServer } from './frontend.ts'
import { createTestHarness } from './helpers.ts'

const root = new URL('../', import.meta.url)
const firstSegment = (path: string) => path.split('/')[1] ?? ''

test('the desktop app\'s copies of the site paths and Ask AI spec are current (run `npm run desktop:export`)', async () => {
  for (const [path, text] of Object.entries(await desktopExports())) {
    assert.equal(readFileSync(new URL(path, root), 'utf8'), text, `${path} is stale`)
  }
})

test('the page segments are the app\'s routes and signing in', async t => {
  const app = readFileSync(new URL('frontend/App.tsx', root), 'utf8')
  const routes = [...app.matchAll(/\{ path: '(\/[^']*)'/g)].map(m => firstSegment(m[1]!))
  const vite = await frontendServer(t)
  const { drivePaths } = await vite.ssrLoadModule('/frontend/workspace/driveViews.ts') as { drivePaths: readonly string[] }
  const expected = new Set([...routes, ...drivePaths, firstSegment(SIGN_IN_PATH)].filter(Boolean))
  assert.deepEqual([...PAGE_SEGMENTS].sort(), [...expected].sort())
})

test('everything the server answers is a page or a file of Folio\'s', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  for (const route of harness.folio.registeredRoutes) {
    assert.ok(folioPathKind(route.url.replace(/:[^/]+|\*/g, 'x')), `${route.method} ${route.url}`)
  }
  // Built assets, and public/'s files at the root.
  for (const name of ['assets', ...readdirSync(new URL('public/', root))]) {
    assert.ok(folioPathKind(`/${name}/x`) !== null || folioPathKind(`/${name}`) !== null, `public/${name}`)
  }
  assert.equal(folioPathKind('/ws/docs/5d053b1d-a6ad-4ffb-a56f-dc7ada50174e'), 'file')
  assert.deepEqual(PAGE_SEGMENTS.filter(segment => (FILE_SEGMENTS as readonly string[]).includes(segment)), [], 'a segment is pages or files, not both')
})

test('Folio\'s pages stay pages; its files and API don\'t; other paths on the host aren\'t Folio\'s', () => {
  for (const path of ['', '/', '/docs/5d053b1d-a6ad-4ffb-a56f-dc7ada50174e?comment=1', '/s/Ab_c-9/x', '/help/plugins/hooks#order', '/oauth/login?returnTo=%2F', '/settings/desktop', '/trash']) {
    assert.equal(folioPathKind(path), 'page', path)
  }
  for (const path of ['/api/attachments/1?download=1', '/api', '/help/index.md', '/help/images/home.webp', '/help/files/quill-v1.0.0.zip', '/llms.txt', '/assets/index-1.js', '/sw.js', '/mcp']) {
    assert.equal(folioPathKind(path), 'file', path)
  }
  for (const path of ['/grafana/', '/other', '//example.com', '/apix']) assert.equal(folioPathKind(path), null, path)
})

test('the desktop app\'s Ask AI reads without the site\'s editing tools', () => {
  const site = askSystemPrompt('site')
  const desktop = askSystemPrompt('desktop')
  for (const tool of ASK_READ_TOOLS) {
    assert.ok(site.includes(tool.name) && desktop.includes(tool.name), tool.name)
  }
  for (const name of ['open_document', 'create_document', 'get_draft', 'edit_body', 'Patch Format', 'page__read_element']) {
    assert.ok(site.includes(name), `the site's prompt has ${name}`)
    assert.ok(!desktop.includes(name), `the desktop prompt leaves out ${name}`)
  }
})
