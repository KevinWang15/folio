import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { PLUGIN_HOOK_NAMES, validatePluginManifest } from '../shared/plugins.ts'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')

function section(page: string, heading: string): string {
  const guide = read(`../docs/${page}.md`)
  const start = guide.indexOf(`\n${heading}\n`)
  assert.ok(start >= 0, `docs/${page}.md has a "${heading}" section`)
  const level = heading.match(/^#+/)![0]
  const rest = guide.slice(start + heading.length + 2)
  const end = rest.search(new RegExp(`\\n#{1,${level.length}} `))
  return end < 0 ? rest : rest.slice(0, end)
}

test('the hook reference documents exactly the hooks Folio has', () => {
  const documented = [...section('plugin-hooks', '## Reference').matchAll(/^### `([^`]+)`$/gm)].map(m => m[1])
  assert.deepEqual(documented, PLUGIN_HOOK_NAMES)
})

test('the @folio/host list matches what the module exports', () => {
  const source = read('../frontend/plugins/host.ts')
  const body = source.slice(source.indexOf('export const hostModule = {'), source.indexOf('} as const'))
  const exported = [...body.matchAll(/^ {2}([A-Za-z]+)[,:]/gm)].map(m => m[1]).sort()
  // Each bullet starts with the names it documents, such as "- `useLocale()`, `getLocale()`: …".
  const documented = [...section('plugin-api', '### `@folio/host`').matchAll(/^- (.+?): /gm)]
    .flatMap(m => [...m[1].matchAll(/`([A-Za-z]+)/g)].map(n => n[1])).sort()
  assert.deepEqual(documented, exported)
})

test('the examples table lists every example plugin', () => {
  const table = section('plugins', '## Try the examples')
  for (const dir of readdirSync(new URL('../examples/plugins/', import.meta.url))) {
    const manifest = JSON.parse(read(`../examples/plugins/${dir}/manifest.json`))
    assert.match(table, new RegExp(`^\\| ${manifest.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`, 'm'), `${manifest.name} is in the table`)
  }
})

test('the manifest example in the guide is valid', () => {
  const json = section('plugins', '### manifest.json').match(/```json\n([\s\S]*?)```/)![1]
  const result = validatePluginManifest(JSON.parse(json), new Set(['assets/icon.svg', 'assets/goal.css']))
  assert.ok(result.ok, result.ok ? '' : result.message)
})

test('the public docs parse, link only to each other, and are all served', async t => {
  const { docsCatalog, docMarkdown, llmsTxt } = await import('../shared/docs.ts')
  const dir = new URL('../docs/', import.meta.url)
  const files = Object.fromEntries(readdirSync(dir).filter(name => name.endsWith('.md')).map(name => [name.slice(0, -3), read(`../docs/${name}`)]))
  const pages = docsCatalog(files)
  const slugs = new Set(pages.map(page => page.slug))
  assert.ok(slugs.has('plugins') && slugs.has('api') && slugs.has('plugin-agents'))
  for (const page of pages) {
    assert.match(page.body, /^# /, `${page.slug} starts with its title`)
    for (const [, target] of page.body.replace(/```[\s\S]*?```/g, '').matchAll(/\]\(([a-z0-9-]+)\.md(?:#[^)]*)?\)/g)) {
      assert.ok(slugs.has(target), `${page.slug} links to ${target}.md, which is not a public page`)
    }
    assert.doesNotMatch(docMarkdown(page, 'https://folio.test'), /\]\([a-z0-9-]+\.md/, `${page.slug} links become absolute`)
  }
  const index = llmsTxt(pages, 'https://folio.test')
  for (const page of pages) assert.ok(index.includes(`https://folio.test/help/${page.slug}.md`), `/llms.txt lists ${page.slug}`)

  const { createTestHarness } = await import('./helpers.ts')
  const harness = await createTestHarness({ site: 'https://folio.test' })
  t.after(() => harness.close())
  const { app } = harness.folio
  const llms = await app.inject({ method: 'GET', url: '/llms.txt' })
  assert.equal(llms.statusCode, 200)
  assert.equal(llms.body, index)
  const page = await app.inject({ method: 'GET', url: '/help/plugin-hooks.md' })
  assert.equal(page.statusCode, 200)
  assert.match(page.headers['content-type'] as string, /text\/markdown/)
  assert.match(page.body, /^# Plugin hooks/)
  assert.equal((await app.inject({ method: 'GET', url: '/help/i18n.md' })).statusCode, 404, 'pages without front matter are not public')
  const full = await app.inject({ method: 'GET', url: '/llms-full.txt' })
  for (const p of pages) assert.ok(full.body.includes(`\n# ${p.title}\n`), `/llms-full.txt has ${p.slug}`)
})
