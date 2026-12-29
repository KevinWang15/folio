import assert from 'node:assert/strict'
import test from 'node:test'
import { resolveRelativePath } from '#shared/paths.ts'
import { findReplacementConflicts, normalizePluginPath, PLUGIN_API_VERSION, validatePluginManifest } from '#shared/plugins.ts'

test('plugin paths stay inside the package', () => {
  assert.equal(normalizePluginPath('./hooks/shell.js'), 'hooks/shell.js')
  assert.equal(normalizePluginPath('../etc/passwd'), null)
  assert.equal(resolveRelativePath('hooks/shell.js', '../shared/util.js'), 'shared/util.js')
  assert.equal(resolveRelativePath('hooks/shell.js', '../../escape.js'), null)
})

test('a valid manifest lists its hook files', () => {
  const result = validatePluginManifest(
    { id: 'acme.theme', name: 'Acme Theme', version: '1.0.0', pluginApiVersion: PLUGIN_API_VERSION, styles: ['theme.css'], replaces: ['shell.layout'] },
    new Set(['manifest.json', 'theme.css', 'hooks/shell.js']),
  )
  assert.ok(result.ok)
  assert.equal(result.hookFiles.length, 1)
  assert.equal(result.hasBootHooks, false)
})

test('when two plugins replace the same hook, the later one conflicts', () => {
  const conflicts = findReplacementConflicts([
    { id: 'p1', manifest: { replaces: ['shell.layout'] } },
    { id: 'p2', manifest: { replaces: ['shell.layout'] } },
  ])
  assert.equal(conflicts.has('p1'), false)
  assert.equal(conflicts.has('p2'), true)
})
