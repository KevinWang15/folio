import assert from 'node:assert/strict'
import test from 'node:test'
import { AI_CONVERSATIONS_PATH } from '#shared/ai.ts'
import { permission } from '#shared/capabilities.ts'
import { DOCS_PATH, FAVORITES_PATH, TEMPLATES_PATH, type DocumentDetail, type DocumentSummary } from '#shared/documents.ts'
import type { DriveResult } from '#shared/drive.ts'
import { NOTIFICATIONS_PATH, NOTIFICATIONS_READ_ALL_PATH } from '#shared/notifications.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { atOrg, can, onDocument, type EffectiveBinding } from '../backend/access/policy.ts'
import { OrgTree } from '../backend/access/tree.ts'
import { createTestHarness, json } from './helpers.ts'

test('the policy evaluator follows organization reach, space and document inheritance, and conditions', () => {
  const tree = new OrgTree([
    { id: 'org-root', parentId: null, name: 'Company' },
    { id: 'org-eng', parentId: 'org-root', name: 'Engineering' },
    { id: 'org-plat', parentId: 'org-eng', name: 'Platform' },
    { id: 'org-prod', parentId: 'org-root', name: 'Product' },
  ])
  const engineering: EffectiveBinding = {
    id: 'b1', via: { type: 'group', id: 'g-eng', name: 'Engineering' }, roleName: 'DocEditor',
    permissions: [permission('doc.read'), permission('doc.write')],
    place: { kind: 'organization', nodeId: 'org-eng', reach: 'descendants' },
  }
  const ownerOnly: EffectiveBinding = {
    id: 'b2', via: { type: 'user' }, roleName: 'OwnerOnly',
    permissions: [permission('doc.delete', 'ownerIsPrincipal')],
    place: { kind: 'space', spaceId: 'sp-1', orgNodeId: 'org-plat' },
  }
  const engineeringOnly: EffectiveBinding = {
    id: 'b3', via: { type: 'user' }, roleName: 'OrgReader',
    permissions: [permission('org.read')],
    place: { kind: 'organization', nodeId: 'org-eng', reach: 'self' },
  }
  const platformDoc = onDocument({ id: 'doc-1', spaceId: 'sp-1', orgNodeId: 'org-plat' })

  assert.equal(can(tree, { userId: 'u-eng', bindings: [engineering] }, 'doc.write', platformDoc, { ownerId: 'u-owner' }), true)
  assert.equal(can(tree, { userId: 'u-prod', bindings: [] }, 'doc.write', platformDoc, { ownerId: 'u-owner' }), false)
  assert.equal(can(tree, { userId: 'u-owner', bindings: [ownerOnly] }, 'doc.delete', platformDoc, { ownerId: 'u-owner' }), true)
  assert.equal(can(tree, { userId: 'u-owner', bindings: [ownerOnly] }, 'doc.delete', platformDoc, { ownerId: 'other' }), false)
  assert.equal(can(tree, { userId: 'u-prod', bindings: [engineeringOnly] }, 'org.read', atOrg('org-eng')), true)
  assert.equal(can(tree, { userId: 'u-prod', bindings: [engineeringOnly] }, 'org.read', atOrg('org-plat')), false)
})

test('owning pages grants nothing: without bindings a person loses their own pages and every self-service feature', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const alice = await harness.user('alice')
  const headers = { cookie: alice.cookie }
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers, payload: { spaceId: personal.id, title: 'TopSecret Launch Codes' },
  }), 201)
  await db.query('DELETE FROM bindings WHERE user_id = $1', [alice.id])

  const all = json<{ documents: DocumentSummary[] }>(await app.inject({ url: `${DOCS_PATH}?view=all`, headers }))
  assert.equal(all.documents.some(d => d.id === page.id), false)
  // Without favorite.read, Home has no favorites count at all.
  assert.deepEqual(json<DriveResult>(await app.inject({ url: `${DOCS_PATH}?counts=home&owner=mine`, headers })).homeCounts, { recent: 0, owned: 0, shared: 0 })
  assert.deepEqual(json<{ spaces: SpaceSummary[] }>(await app.inject({ url: SPACES_PATH, headers })).spaces, [])

  for (const [method, url, status] of [
    ['GET', NOTIFICATIONS_PATH, 403],
    ['POST', NOTIFICATIONS_READ_ALL_PATH, 403],
    ['GET', `${SPACES_PATH}/personal`, 404],
    ['GET', AI_CONVERSATIONS_PATH, 403],
    ['GET', `${DOCS_PATH}?view=favorites`, 403],
    ['PUT', `${FAVORITES_PATH}/doc/${page.id}`, 403],
    ['GET', TEMPLATES_PATH, 403],
  ] as const) {
    assert.equal((await app.inject({ method, url, headers })).statusCode, status, `${method} ${url}`)
  }
})
