import assert from 'node:assert/strict'
import { execFile } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { promisify } from 'node:util'
import { buildPluginHarness } from '../scripts/build-plugin-harness.ts'

const run = promisify(execFile)
const repo = new URL('..', import.meta.url).pathname

// The built script, as an agent downloads it. It sits under node_modules so it finds this repository's esbuild.
async function harness(t: test.TestContext) {
  const script = await buildPluginHarness(join(repo, 'node_modules/.cache/folio-plugin-test', `folio-plugin-${process.pid}.mjs`))
  const work = mkdtempSync(join(tmpdir(), 'folio-plugin-'))
  t.after(() => { rmSync(work, { recursive: true, force: true }); rmSync(script, { force: true }) })
  const pack = async (files: Record<string, string> | string) => {
    const dir = typeof files === 'string' ? files : join(work, `p${Math.random().toString(36).slice(2)}`)
    if (typeof files !== 'string') {
      for (const [path, body] of Object.entries(files)) {
        mkdirSync(join(dir, path, '..'), { recursive: true })
        writeFileSync(join(dir, path), body)
      }
    }
    try {
      const { stdout } = await run(process.execPath, [script, 'pack', dir, '--out', join(work, 'out.zip')])
      return { code: 0, stdout, stderr: '' }
    } catch (error) {
      const failed = error as { code: number; stdout: string; stderr: string }
      return { code: failed.code, stdout: failed.stdout, stderr: failed.stderr }
    }
  }
  return { script, pack }
}

const manifest = (extra = {}) => JSON.stringify({ pluginApiVersion: 1, id: 'test.harness', name: 'Harness test', version: '1.0.0', ...extra })

test('folio-plugin.mjs pack builds and checks packages the way Folio does', async t => {
  const { script, pack } = await harness(t)

  await t.test('prints help', async () => {
    const { stdout } = await run(process.execPath, [script, '--help'])
    assert.match(stdout, /folio-plugin: pack a Folio plugin/)
  })

  await t.test('bundles a plugin with a src/ folder', async () => {
    const result = await pack({
      'manifest.json': manifest(),
      'src/greeting.js': 'export const greeting = name => `Hello, ${name}`\n',
      'src/hooks/shell.jsx': "import { greeting } from '../greeting.js'\nexport function overlays(input, next) { return [...next(input), { id: 'hi', render: () => <p>{greeting('Ada')}</p> }] }\n",
      'src/hooks/ask.js': "import { greeting } from '../greeting.js'\nexport function systemPrompt(prompt, next) { return `${next(prompt)}\\n${greeting('AI')}` }\n",
    })
    assert.equal(result.code, 0, result.stderr)
    const report = JSON.parse(result.stdout)
    assert.equal(report.id, 'test.harness')
    assert.deepEqual(report.hooks, ['hooks/ask.js', 'hooks/shell.js'])
  })

  await t.test('packs a plugin already in Folio\'s layout', async () => {
    const result = await pack({ 'manifest.json': manifest(), 'hooks/shell.js': 'export function sidebarItems(input, next) { return next(input) }\n' })
    assert.equal(result.code, 0, result.stderr)
  })

  await t.test('refuses a hook file that exports something else', async () => {
    const result = await pack({ 'manifest.json': manifest(), 'hooks/router.js': 'export const PATH = "/x"\nexport function routes(input, next) { return next(input) }\n' })
    assert.equal(result.code, 2)
    assert.match(result.stderr, /hooks\/router\.js exports "PATH"/)
  })

  await t.test('refuses imports Folio does not provide', async () => {
    const result = await pack({ 'manifest.json': manifest(), 'hooks/shell.js': 'import _ from "lodash"\nexport function overlays(i, n) { return n(i) }\n' })
    assert.equal(result.code, 2)
    assert.match(result.stderr, /imports "lodash"/)
  })

  await t.test('refuses what the manifest check refuses', async () => {
    const result = await pack({ 'manifest.json': manifest({ homepage: 'x' }) })
    assert.equal(result.code, 2)
    assert.match(result.stderr, /Unknown field "homepage"/)
  })
})
