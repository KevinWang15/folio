import assert from 'node:assert/strict'
import test from 'node:test'
import type { VersionDiffLine } from '../shared/documents.ts'
import { diffHunks } from '../frontend/editor/versionDiff.ts'

const context = (n: number): VersionDiffLine => ({ type: 'context', content: 'line ' + n, oldLine: n, newLine: n })

test('unchanged runs away from a change collapse into one gap row', () => {
  const lines = Array.from({ length: 20 }, (_, i) => context(i + 1))
  lines.splice(10, 0, { type: 'added', content: 'new', oldLine: null, newLine: 11 })
  const rows = diffHunks(lines)
  assert.deepEqual(rows.map(row => row.type), ['gap', 'context', 'context', 'context', 'added', 'context', 'context', 'context', 'gap'])
  assert.deepEqual(rows.filter(row => row.type === 'gap').map(row => (row as { count: number }).count), [7, 7])
})

test('a diff without changes is a single gap and short contexts are kept', () => {
  assert.deepEqual(diffHunks([context(1), context(2)]), [{ type: 'gap', count: 2 }])
  const near = [context(1), { type: 'removed', content: 'x', oldLine: 2, newLine: null } satisfies VersionDiffLine, context(3)]
  assert.deepEqual(diffHunks(near), near)
})
