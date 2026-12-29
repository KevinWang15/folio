import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import test from 'node:test'
import { PLUGIN_HOOK_NAMES, validatePluginManifest } from '../shared/plugins.ts'

const read = (path: string) => readFileSync(new URL(path, import.meta.url), 'utf8')
const guide = read('../docs/plugins.md')

function section(heading: string): string {
  const start = guide.indexOf(`\n${heading}\n`)
  assert.ok(start >= 0, `docs/plugins.md has a "${heading}" section`)
  const level = heading.match(/^#+/)![0]
  const rest = guide.slice(start + heading.length + 2)
  const end = rest.search(new RegExp(`\\n#{1,${level.length}} `))
  return end < 0 ? rest : rest.slice(0, end)
}

test('the hook reference documents exactly the hooks Folio has', () => {
  const documented = [...section('## Hook reference').matchAll(/^### `([^`]+)`$/gm)].map(m => m[1])
  assert.deepEqual(documented, PLUGIN_HOOK_NAMES)
})

test('the @folio/host list matches what the module exports', () => {
  const source = read('../frontend/plugins/host.ts')
  const body = source.slice(source.indexOf('export const hostModule = {'), source.indexOf('} as const'))
  const exported = [...body.matchAll(/^ {2}([A-Za-z]+)[,:]/gm)].map(m => m[1]).sort()
  // Each bullet starts with the names it documents, such as "- `useLocale()`, `getLocale()`: …".
  const documented = [...section('### `@folio/host`').matchAll(/^- (.+?): /gm)]
    .flatMap(m => [...m[1].matchAll(/`([A-Za-z]+)/g)].map(n => n[1])).sort()
  assert.deepEqual(documented, exported)
})

test('the examples table lists every example plugin', () => {
  const table = section('## Try the examples')
  for (const dir of readdirSync(new URL('../examples/plugins/', import.meta.url))) {
    const manifest = JSON.parse(read(`../examples/plugins/${dir}/manifest.json`))
    assert.match(table, new RegExp(`^\\| ${manifest.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} \\|`, 'm'), `${manifest.name} is in the table`)
  }
})

test('the manifest example in the guide is valid', () => {
  const json = section('### manifest.json').match(/```json\n([\s\S]*?)```/)![1]
  const result = validatePluginManifest(JSON.parse(json), new Set(['assets/icon.svg', 'assets/goal.css']))
  assert.ok(result.ok, result.ok ? '' : result.message)
})
