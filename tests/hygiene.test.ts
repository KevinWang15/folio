import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { extname, join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

const ROOT = fileURLToPath(new URL('../', import.meta.url))
const TEXT_EXTS = new Set(['.ts', '.tsx', '.js', '.mjs', '.cjs', '.scss', '.css', '.html', '.json', '.sql', '.md', '.py', '.yml', '.yaml', '.rs', '.toml', '.sh', '.nsh', '.plist', '.txt'])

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

/** The repository's text files as git sees them: tracked, or new and not ignored. Nested checkouts are skipped. */
function repositoryFiles(): string[] {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: ROOT, encoding: 'utf8' })
  return listed.split('\0').filter(path => path && !path.endsWith('/') && TEXT_EXTS.has(extname(path)) && existsSync(join(ROOT, path)))
}

test('repository contains zero forbidden external/internal identifiers', async () => {
  const violations: string[] = []
  for (const path of repositoryFiles()) {
    if (path === 'package-lock.json') continue
    const content = await readFile(join(ROOT, path), 'utf8')
    for (const pattern of FORBIDDEN) {
      if (pattern.test(content)) {
        violations.push(`${path} matched ${pattern}`)
      }
    }
  }
  assert.deepEqual(violations, [], `Found forbidden references:\n${violations.join('\n')}`)
})
