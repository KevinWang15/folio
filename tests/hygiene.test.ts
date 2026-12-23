import assert from 'node:assert/strict'
import { readdir, readFile } from 'node:fs/promises'
import { extname, join, relative } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const SKIP_DIRS = new Set(['node_modules', 'dist', '.git', '.data', '.models'])
const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.scss', '.css', '.html', '.json', '.sql', '.md', '.py', '.yml', '.yaml'])

// Encoded patterns checked so this test file itself stays clean.
const FORBIDDEN: readonly RegExp[] = [
  new RegExp(['jq', 'ui'].join(''), 'i'),
  new RegExp(['tools', 'hub'].join('-?'), 'i'),
  new RegExp(['jq', 'domain'].join(''), 'i'),
  new RegExp(['th', 'pat_'].join('')),
  new RegExp(['--', 'jq-'].join('')),
  new RegExp(['data-', 'jq-'].join('')),
  new RegExp(['ai-', 'finops'].join(''), 'i'),
]

async function walk(dir: string): Promise<string[]> {
  const entries = await readdir(dir, { withFileTypes: true })
  const files: string[] = []
  for (const entry of entries) {
    if (SKIP_DIRS.has(entry.name)) continue
    const full = join(dir, entry.name)
    if (entry.isDirectory()) {
      files.push(...await walk(full))
    } else if (entry.isFile() && TEXT_EXTS.has(extname(entry.name))) {
      files.push(full)
    }
  }
  return files
}

test('repository contains zero forbidden external/internal identifiers', async () => {
  const files = await walk(ROOT)
  const violations: string[] = []
  for (const file of files) {
    const rel = relative(ROOT, file)
    if (rel === 'package-lock.json') continue
    const content = await readFile(file, 'utf8')
    for (const pattern of FORBIDDEN) {
      if (pattern.test(content)) {
        violations.push(`${rel} matched ${pattern}`)
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden references:\n${violations.join('\n')}`)
})
