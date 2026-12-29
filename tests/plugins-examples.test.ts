import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { createZip, extractPluginZip } from '../frontend/plugins/zip.ts'
import { buildExamplePlugin } from '../scripts/build-example-plugins.ts'
import { checkPluginPackage } from '../scripts/plugin-harness/check.ts'

const examplesDir = new URL('../examples/plugins/', import.meta.url).pathname

for (const name of readdirSync(examplesDir).sort()) {
  test(`example plugin ${name} builds into a package Folio accepts`, async () => {
    const { manifest, files } = await buildExamplePlugin(join(examplesDir, name))
    const extracted = await extractPluginZip((await createZip(files)).buffer)
    const checked = checkPluginPackage(Object.fromEntries([...extracted].map(([path, file]) => [path, file.bytes])))
    assert.equal(manifest.id, checked.manifest.id)
    assert.ok(checked.hookFiles.length > 0, 'uses at least one hook')
  })
}
