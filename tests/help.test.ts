import assert from 'node:assert/strict'
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join, relative, sep } from 'node:path'
import test from 'node:test'
import type { Token, Tokens } from 'marked'
import {
  buildHelpCatalog,
  helpPageMarkdown,
  lexHelp,
  llmsTxt,
  resolveHelpImage,
  resolveHelpLink,
  slugifyHeading,
  type HelpCatalog,
} from '#shared/help.ts'
import { hookLocation, PLUGIN_HOOK_NAMES, validatePluginManifest } from '#shared/plugins.ts'
import { exampleZipName } from '../scripts/build-example-plugins.ts'
import { frontendServer } from './frontend.ts'
import { createTestHarness } from './helpers.ts'

const root = new URL('../docs/help/', import.meta.url).pathname

function readPages(): Record<string, string> {
  const files: Record<string, string> = {}
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const path = join(dir, name)
      if (statSync(path).isDirectory()) walk(path)
      else if (name.endsWith('.md')) files[relative(root, path).split(sep).join('/')] = readFileSync(path, 'utf8')
    }
  }
  walk(root)
  return files
}

const catalog: HelpCatalog = buildHelpCatalog(readPages())
const page = (slug: string) => {
  const found = catalog.bySlug.get(slug)
  assert.ok(found, `Help has a ${slug || 'index'} page`)
  return found
}

function walkTokens(tokens: readonly Token[], visit: (token: Token) => void) {
  for (const token of tokens) {
    visit(token)
    const nested = [
      ...('tokens' in token && Array.isArray(token.tokens) ? token.tokens : []),
      ...(token.type === 'list' ? (token as Tokens.List).items : []),
      ...(token.type === 'table' ? [...(token as Tokens.Table).header, ...(token as Tokens.Table).rows.flat()].flatMap(cell => cell.tokens) : []),
    ] as Token[]
    walkTokens(nested, visit)
  }
}

/** The body of a section: from its heading to the next heading at its level or above. */
function section(slug: string, heading: string): string {
  const body = page(slug).body
  const level = heading.match(/^#+/)![0].length
  const start = body.indexOf(`\n${heading}\n`)
  assert.ok(start >= 0, `${slug} has a "${heading}" section`)
  const rest = body.slice(start + heading.length + 2)
  const end = rest.search(new RegExp(`\\n#{1,${level}} `))
  return end < 0 ? rest : rest.slice(0, end)
}

test('every Help page has a title, a section and a summary, and lives at its file\'s path', () => {
  assert.equal(catalog.pages[0]?.slug, '', 'docs/help/index.md comes first')
  for (const p of catalog.pages) {
    assert.ok(p.title && p.section && p.summary, `${p.sourcePath} has title, section and summary`)
    assert.equal(p.slug, p.sourcePath.replace(/\.md$/, '').replace(/(^|\/)index$/, ''))
    assert.doesNotMatch(p.body, /^# /, `${p.sourcePath}: the title comes from the front matter, not a # heading`)
  }
  assert.equal(new Set(catalog.sections.map(s => s.title)).size, catalog.sections.length)
})

test('every link, anchor and image on a Help page leads somewhere', () => {
  const known = new Set(catalog.bySlug.keys())
  for (const p of catalog.pages) {
    const ids = new Set(p.headings.map(h => h.id))
    walkTokens(lexHelp(p.body), token => {
      if (token.type === 'link') {
        const href = (token as Tokens.Link).href
        const link = resolveHelpLink(href, p.sourcePath, known)
        assert.ok(link, `${p.sourcePath}: the link ${href} goes nowhere`)
        if (link.kind === 'anchor') assert.ok(ids.has(link.hash), `${p.sourcePath}: no heading #${link.hash}`)
        if (link.kind === 'page' && link.hash) {
          assert.ok(catalog.bySlug.get(link.slug)!.headings.some(h => h.id === link.hash), `${p.sourcePath}: ${href} has no such heading`)
        }
      }
      if (token.type === 'image') {
        const src = (token as Tokens.Image).href
        const path = resolveHelpImage(src, p.sourcePath)
        assert.ok(path && existsSync(join(root, path)), `${p.sourcePath}: the image ${src} is missing`)
        assert.ok((token as Tokens.Image).text.trim(), `${p.sourcePath}: the image ${src} needs alt text`)
      }
    })
  }
})

test('heading anchors are GitHub-style and unique on a page', () => {
  assert.equal(slugifyHeading('`boot.stockCss`'), 'bootstockcss')
  assert.equal(slugifyHeading('Sharing & access'), 'sharing-and-access')
  for (const p of catalog.pages) {
    const ids = p.headings.map(h => h.id)
    assert.equal(new Set(ids).size, ids.length, `${p.sourcePath} has unique anchors`)
  }
})

test('the hook reference documents exactly the hooks Folio has', () => {
  const documented = [...section('plugins/hooks', '## Reference').matchAll(/^### `([^`]+)`$/gm)].map(m => m[1])
  assert.deepEqual(documented, PLUGIN_HOOK_NAMES)
})

test('the @folio/host list matches what the module exports', async t => {
  const vite = await frontendServer(t)
  const { hostModule } = await vite.ssrLoadModule('/frontend/plugins/host.ts')
  const exported = Object.keys(hostModule).sort()
  // Each bullet starts with the names it documents, such as "- `useLocale()`, `getLocale()`: …".
  const documented = [...section('plugins/api', '### `@folio/host`').matchAll(/^- (.+?): /gm)]
    .flatMap(m => [...m[1].matchAll(/`([A-Za-z]+)/g)].map(n => n[1])).sort()
  assert.deepEqual(documented, exported)
  for (const p of catalog.pages) {
    for (const [, names] of p.body.matchAll(/import \{([^}]+)\} from '@folio\/host'/g)) {
      for (const name of names.split(',').map(n => n.trim()).filter(Boolean)) {
        assert.ok(exported.includes(name), `${p.sourcePath} imports ${name} from @folio/host, which doesn't exist`)
      }
    }
  }
})

test('the examples page covers every example plugin', () => {
  const examples = page('plugins/examples').body
  for (const dir of readdirSync(new URL('../examples/plugins/', import.meta.url))) {
    const { name, version } = JSON.parse(readFileSync(new URL(`../examples/plugins/${dir}/manifest.json`, import.meta.url), 'utf8'))
    assert.match(examples, new RegExp(`^\\| ${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`, 'm'), `${name} is in the table`)
    assert.ok(examples.includes(`(/help/files/${exampleZipName(dir, version)})`), `${name}'s download link matches what npm run plugins:build makes`)
    assert.ok(examples.includes(`\n## ${name}\n`), `${name} has its own section`)
  }
})

test('the manifests and hook files in Help are valid', () => {
  const manifests = [section('plugins', '### manifest.json'), section('plugins/quick-start', '## 1. Make the folder')]
    .map(text => JSON.parse(text.match(/```json\n([\s\S]*?)```/)![1]))
  for (const manifest of manifests) {
    const result = validatePluginManifest(manifest, new Set(['assets/icon.svg', 'assets/goal.css']))
    assert.ok(result.ok, result.ok ? '' : result.message)
  }
  const hookFile = section('plugins/quick-start', '## 2. Add the hook').match(/```js\n([\s\S]*?)```/)![1]
  const allowed = new Set(PLUGIN_HOOK_NAMES.filter(h => h.startsWith('shell.')).map(h => hookLocation(h).exportName))
  for (const [, name] of hookFile.matchAll(/export function (\w+)/g)) assert.ok(allowed.has(name), `the quick start's hooks/shell.js exports ${name}`)
})

test('pages as Markdown have absolute links, and llms.txt lists every page', () => {
  const site = 'https://folio.test'
  for (const p of catalog.pages) {
    const markdown = helpPageMarkdown(p, catalog, site).replace(/```[\s\S]*?```/g, '').replace(/`[^`]*`/g, '')
    assert.ok(markdown.startsWith(`# ${p.title}\n`))
    for (const [, target] of markdown.matchAll(/\]\(([^)\s]+)/g)) {
      assert.match(target, /^(https?:|mailto:|folio:)/, `${p.sourcePath}: ${target} is not absolute in Markdown`)
    }
  }
  const index = llmsTxt(catalog, site)
  for (const p of catalog.pages) assert.ok(index.includes(`${site}/help/${p.slug || 'index'}.md`), `llms.txt lists ${p.sourcePath}`)
})

test('the API page documents the MCP tools, the REST routes and the capabilities', () => {
  const api = page('api').body
  for (const term of ['patch_document', 'GET /api/docs/:id', 'doc.review']) assert.ok(api.includes(term), term)
})

test('the server answers Help as text for scripts and as the app for browsers', async t => {
  const harness = await createTestHarness({ site: 'https://folio.test' })
  t.after(() => harness.close())
  const { app } = harness.folio
  const get = (url: string, accept?: string) => app.inject({ method: 'GET', url, headers: accept ? { accept } : {} })

  const llms = await get('/llms.txt')
  assert.equal(llms.statusCode, 200)
  assert.equal(llms.body, llmsTxt(catalog, 'https://folio.test'))
  for (const url of ['/help/plugins/hooks.md', '/help/plugins/hooks', '/help/index.md', '/help']) {
    const res = await get(url)
    assert.equal(res.statusCode, 200, url)
    assert.match(res.headers['content-type'] as string, /text\/markdown/, url)
    assert.match(res.headers.vary as string, /Accept/, url)
  }
  assert.match((await get('/help/plugins/hooks.md')).body, /^# Plugin hooks\n/)
  const browser = await get('/help/plugins/hooks', 'text/html,application/xhtml+xml')
  assert.doesNotMatch(browser.headers['content-type'] as string ?? '', /markdown/, 'a browser gets the app, not Markdown')
  const image = await get('/help/images/home.webp')
  assert.equal(image.statusCode, 200)
  assert.equal(image.headers['content-type'], 'image/webp')
  assert.equal((await get('/help/nope.md')).statusCode, 404)
  assert.equal((await get('/help/images/..%2Findex.md')).statusCode, 404, 'image names cannot leave the images folder')
  const full = await get('/llms-full.txt')
  for (const p of catalog.pages) assert.ok(full.body.includes(`\n# ${p.title}\n`), `/llms-full.txt has ${p.sourcePath}`)
})
