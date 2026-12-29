import assert from 'node:assert/strict'
import { readdirSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { hookLocation, validatePluginManifest } from '../shared/plugins.ts'
import { createStoredZip, extractPluginZip } from '../frontend/plugins/zip.ts'
import { rewritePluginModuleSpecifiers } from '../frontend/plugins/rewrite.ts'
import { buildExamplePlugin } from '../scripts/build-example-plugins.ts'

const HOST_MODULES = new Set(['react', 'react-dom', 'react/jsx-runtime', 'react-router', '@folio/api', '@folio/ui', '@folio/host'])
const examplesDir = new URL('../examples/plugins/', import.meta.url).pathname

// Names a built ES module exports, from esbuild's `export { a as b }` blocks and `export function` lines.
function exportedNames(source: string): string[] {
  const names = [...source.matchAll(/export\s*\{([^}]*)\}/g)].flatMap(m => m[1].split(',').map(part => part.trim().split(/\s+as\s+/).at(-1)!).filter(Boolean))
  return [...names, ...[...source.matchAll(/export\s+(?:async\s+)?(?:function|const|let|class)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1])]
}

for (const name of readdirSync(examplesDir).sort()) {
  test(`example plugin ${name} builds into a package Folio accepts`, async () => {
    const { manifest, files } = await buildExamplePlugin(join(examplesDir, name))
    const extracted = await extractPluginZip(createStoredZip(files).buffer)
    const validation = validatePluginManifest(JSON.parse(new TextDecoder().decode(extracted.get('manifest.json')!.bytes)), new Set(extracted.keys()))
    assert.ok(validation.ok, validation.ok ? '' : validation.message)
    assert.equal(manifest.id, validation.manifest.id)
    assert.ok(validation.hookFiles.length > 0, 'uses at least one hook')

    for (const hookFile of validation.hookFiles) {
      const source = new TextDecoder().decode(extracted.get(hookFile.path)!.bytes)
      const allowed = new Set(hookFile.targets.map(target => hookLocation(target).exportName))
      for (const exported of exportedNames(source)) {
        assert.ok(allowed.has(exported), `${hookFile.path} exports "${exported}", which is not a ${hookLocation(hookFile.targets[0]).domain}.* hook`)
      }
    }
    for (const [path, file] of extracted) {
      if (!path.endsWith('.js')) continue
      rewritePluginModuleSpecifiers(new TextDecoder().decode(file.bytes), path, spec => {
        if (spec.startsWith('./') || spec.startsWith('../')) {
          const target = new URL(spec, `file:///${path}`).pathname.slice(1)
          assert.ok(extracted.has(target), `${path} imports ${spec}, which is not in the package`)
        } else {
          assert.ok(HOST_MODULES.has(spec), `${path} imports "${spec}", which Folio doesn't provide to plugins`)
        }
        return null
      })
    }
  })
}
