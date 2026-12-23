import assert from 'node:assert/strict'
import test from 'node:test'
import { atOrg, can, onDocument, type EffectiveBinding } from '../backend/access/policy.ts'
import { OrgTree, type TreeNode } from '../backend/access/tree.ts'
import { createPasswordRateLimiter, hashPassword, verifyPassword } from '../backend/auth/password.ts'
import { isWellFormed, newSecret, secretHash } from '../backend/tokens/secret.ts'
import { permission } from '../shared/capabilities.ts'
import { countWords, extractHeadings, markdownText } from '../shared/markdown.ts'
import {
  findReplacementConflicts,
  normalizePluginPath,
  PLUGIN_API_VERSION,
  resolveRelativePluginPath,
  validatePluginManifest,
} from '../shared/plugins.ts'
import { applyPatch } from '../shared/textPatch.ts'

test('textPatch applies multi-hunk updates and rejects missing context', () => {
  const original = [
    '# Title',
    '',
    'First paragraph.',
    'Second paragraph.',
    '',
    '## Footer',
    'Draft status.',
  ].join('\n')

  const patch = [
    '*** Begin Patch',
    '@@ # Title',
    ' # Title',
    ' ',
    '-First paragraph.',
    '+Updated first paragraph.',
    '@@ ## Footer',
    ' ## Footer',
    '-Draft status.',
    '+Published status.',
    '*** End Patch',
  ].join('\n')

  const applied = applyPatch(original, patch)
  assert.equal(applied.ok, true)
  if (applied.ok) {
    assert.match(applied.text, /Updated first paragraph\./)
    assert.match(applied.text, /Published status\./)
    assert.equal(applied.hunks, 2)
  }

  const bad = applyPatch(original, '*** Begin Patch\n@@\n-Does not exist\n+Replacement\n*** End Patch')
  assert.equal(bad.ok, false)
})

test('markdown helpers extract headings, word counts (EN + CJK), and plain text', () => {
  const md = '# Overview\n\nHello @ada and @linus! 这是中文文档。\n\n## API Design\n\n`code` **bold**'
  const headings = extractHeadings(md)
  assert.equal(headings.length, 2)
  assert.equal(headings[0]?.text, 'Overview')
  assert.equal(headings[1]?.level, 2)
  assert.ok(countWords(md) >= 12)
  assert.doesNotMatch(markdownText(md), /\*\*/)
})

test('password scrypt hashing, verification, and throttle rate limiting', async () => {
  const hash = await hashPassword('CorrectHorseBatteryStaple1!')
  assert.ok(hash.startsWith('$scrypt$'))
  assert.equal(await verifyPassword('CorrectHorseBatteryStaple1!', hash), true)
  assert.equal(await verifyPassword('wrong-password', hash), false)

  const limiter = createPasswordRateLimiter({ maxFailures: 3, windowMs: 60_000 })
  assert.doesNotThrow(() => limiter.check('127.0.0.1', 'u1'))
  limiter.recordFailure('127.0.0.1', 'u1')
  limiter.recordFailure('127.0.0.1', 'u1')
  limiter.recordFailure('127.0.0.1', 'u1')
  assert.throws(() => limiter.check('127.0.0.1', 'u1'))
  limiter.recordSuccess('u1')
  assert.doesNotThrow(() => limiter.check('127.0.0.2', 'u1'))
})

test('PAT flpat_ minting and CRC32 checksum verification', () => {
  const secret = newSecret()
  assert.ok(secret.startsWith('flpat_'))
  assert.equal(isWellFormed(secret), true)
  assert.equal(secretHash(secret).byteLength, 32)

  // Flipping a single character breaks checksum immediately
  const tampered = secret.slice(0, -1) + (secret.endsWith('0') ? '1' : '0')
  assert.equal(isWellFormed(tampered), false)
})

test('4-scope RBAC policy evaluator enforces org reach, space/doc inheritance, and conditions', () => {
  const rows: TreeNode[] = [
    { id: 'org-root', parentId: null, name: 'Company' },
    { id: 'org-eng', parentId: 'org-root', name: 'Engineering' },
    { id: 'org-plat', parentId: 'org-eng', name: 'Platform' },
    { id: 'org-prod', parentId: 'org-root', name: 'Product' },
  ]
  const tree = new OrgTree(rows)

  const engBinding: EffectiveBinding = {
    id: 'b1',
    via: { type: 'group', id: 'g-eng', name: 'Engineering' },
    roleName: 'DocEditor',
    permissions: [permission('doc.read'), permission('doc.write')],
    place: { kind: 'organization', nodeId: 'org-eng', reach: 'descendants' },
  }
  const ownerBinding: EffectiveBinding = {
    id: 'b2',
    via: { type: 'user' },
    roleName: 'OwnerOnly',
    permissions: [permission('doc.delete', 'ownerIsPrincipal')],
    place: { kind: 'space', spaceId: 'sp-1', orgNodeId: 'org-plat' },
  }
  const selfOrgBinding: EffectiveBinding = {
    id: 'b3',
    via: { type: 'user' },
    roleName: 'OrgReader',
    permissions: [permission('org.read')],
    place: { kind: 'organization', nodeId: 'org-eng', reach: 'self' },
  }

  const platDoc = onDocument({ id: 'doc-1', spaceId: 'sp-1', orgNodeId: 'org-plat' })

  // Engineering member gets doc.write on descendant org Platform
  assert.equal(can(tree, { userId: 'u-eng', bindings: [engBinding] }, 'doc.write', platDoc, { ownerId: 'u-owner' }), true)
  // Product member with no matching binding cannot write Engineering doc
  assert.equal(can(tree, { userId: 'u-prod', bindings: [] }, 'doc.write', platDoc, { ownerId: 'u-owner' }), false)

  // Condition ownerIsPrincipal allows owner and denies non-owner
  assert.equal(can(tree, { userId: 'u-owner', bindings: [ownerBinding] }, 'doc.delete', platDoc, { ownerId: 'u-owner' }), true)
  assert.equal(can(tree, { userId: 'u-owner', bindings: [ownerBinding] }, 'doc.delete', platDoc, { ownerId: 'other' }), false)

  // Reach `self` allows org-eng but NOT child org-plat
  assert.equal(can(tree, { userId: 'u-prod', bindings: [selfOrgBinding] }, 'org.read', atOrg('org-eng')), true)
  assert.equal(can(tree, { userId: 'u-prod', bindings: [selfOrgBinding] }, 'org.read', atOrg('org-plat')), false)
})

test('plugin manifest validation, path traversal prevention, and replacement conflicts', () => {
  assert.equal(normalizePluginPath('./hooks/shell.js'), 'hooks/shell.js')
  assert.equal(normalizePluginPath('../etc/passwd'), null)
  assert.equal(resolveRelativePluginPath('hooks/shell.js', '../shared/util.js'), 'shared/util.js')
  assert.equal(resolveRelativePluginPath('hooks/shell.js', '../../escape.js'), null)

  const ok = validatePluginManifest(
    {
      id: 'acme.theme',
      name: 'Acme Theme',
      version: '1.0.0',
      pluginApiVersion: PLUGIN_API_VERSION,
      styles: ['theme.css'],
      replaces: ['shell.layout'],
    },
    new Set(['manifest.json', 'theme.css', 'hooks/shell.js']),
    PLUGIN_API_VERSION,
  )
  assert.equal(ok.ok, true)
  if (ok.ok) {
    assert.equal(ok.hookFiles.length, 1)
    assert.equal(ok.hasBootHooks, false)
  }

  const conflicts = findReplacementConflicts([
    { id: 'p1', manifest: { replaces: ['shell.layout'] } },
    { id: 'p2', manifest: { replaces: ['shell.layout'] } },
  ])
  assert.equal(conflicts.has('p1'), false)
  assert.equal(conflicts.has('p2'), true)
})
