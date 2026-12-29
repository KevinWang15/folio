import assert from 'node:assert/strict'
import test from 'node:test'
import {
  BINDINGS_PATH,
  EXPLAIN_PATH,
  GROUPS_PATH,
  ORG_PATH,
  ROLES_PATH,
  type ExplainResponse,
  type GroupView,
  type OrgTreeView,
  type RoleView,
} from '#shared/access.ts'
import { permission } from '#shared/capabilities.ts'
import { DOCS_PATH, type DocumentDetail } from '#shared/documents.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { bindSystemRole } from '../backend/access/roles.ts'
import { createTestHarness, json, orgNode } from './helpers.ts'

test('administrators make custom roles, groups and organization bindings, and roles need complete permissions', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const member = await harness.user('bob')
  const headers = { cookie: admin.cookie }
  const nodeId = await orgNode(app, admin.cookie, 'R&D')
  const role = json<RoleView>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers,
    payload: { name: 'CustomDocReviewer', description: 'Read and suggest edits only', permissions: [permission('doc.read'), permission('doc.suggest')] },
  }), 201)
  const group = json<GroupView>(await app.inject({ method: 'POST', url: GROUPS_PATH, headers, payload: { name: 'Reviewers' } }), 201)
  json(await app.inject({ method: 'PUT', url: `${GROUPS_PATH}/${group.id}/members/${member.id}`, headers }))
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers,
    payload: { subject: { type: 'group', id: group.id }, roleId: role.id, scope: { kind: 'organization', nodeId, reach: 'descendants' } },
  }), 201)
  const incomplete = await app.inject({ method: 'POST', url: ROLES_PATH, headers, payload: { name: 'Incomplete', permissions: [{ capability: 'doc.read' }] } })
  assert.equal(incomplete.statusCode, 400)
})

test('the explainer reports a manager condition without granting global authority', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const admin = await harness.user('admin', { admin: true })
  const member = await harness.user('bob')
  const explain = async (capability: string) => json<ExplainResponse>(await harness.folio.app.inject({
    url: `${EXPLAIN_PATH}?userId=${member.id}&capability=${capability}&kind=global`, headers: { cookie: admin.cookie },
  }))
  const manager = await explain('group.write')
  assert.equal(manager.conditional, true)
  assert.equal(manager.allowed, false)
  assert.equal((await explain('user.write')).allowed, false)
})

test('a delegated role.write grant cannot change a role that is already bound', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const helper = await harness.user('helper')
  const role = json<RoleView>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: admin.cookie },
    payload: { name: 'DelegatedOps', permissions: [permission('role.read'), permission('role.write')] },
  }), 201)
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: admin.cookie },
    payload: { subject: { type: 'user', id: helper.id }, roleId: role.id, scope: { kind: 'global' } },
  }), 201)
  const escalate = await app.inject({
    method: 'PATCH', url: `${ROLES_PATH}/${role.id}`, headers: { cookie: helper.cookie }, payload: { permissions: [permission('global-binding.write')] },
  })
  assert.equal(escalate.statusCode, 403)
})

test('a group that a binding uses cannot be deleted until the binding is gone', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const alice = await harness.user('alice')
  const group = json<GroupView>(await app.inject({ method: 'POST', url: GROUPS_PATH, headers: { cookie: admin.cookie }, payload: { name: 'Locked Team' } }), 201)
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie: alice.cookie } }))
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: alice.cookie }, payload: { spaceId: personal.id, title: 'Team notes' },
  }), 201)
  const roles = json<{ roles: RoleView[] }>(await app.inject({ url: ROLES_PATH, headers: { cookie: admin.cookie } })).roles
  const binding = json<{ id: string }>(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: alice.cookie },
    payload: { subject: { type: 'group', id: group.id }, roleId: roles.find(r => r.name === 'DocViewer')!.id, scope: { kind: 'document', documentId: page.id } },
  }), 201)
  const deleteGroup = () => app.inject({ method: 'DELETE', url: `${GROUPS_PATH}/${group.id}`, headers: { cookie: admin.cookie } })
  assert.equal(json<{ code: string }>(await deleteGroup(), 409).code, 'groupInUse')
  assert.equal((await app.inject({ method: 'DELETE', url: `${BINDINGS_PATH}/${binding.id}`, headers: { cookie: alice.cookie } })).statusCode, 204)
  assert.equal((await deleteGroup()).statusCode, 204)
})

test('the organization is invisible without org.read', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  assert.deepEqual(json<OrgTreeView>(await harness.folio.app.inject({ url: ORG_PATH })).nodes, [])
})

test('moving an organization node under a bound branch needs org-binding.write', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const admin = await harness.user('ada', { admin: true })
  const bob = await harness.user('bob')
  const branchA = await orgNode(app, admin.cookie, 'BranchA')
  const branchB = await orgNode(app, admin.cookie, 'BranchB')
  const { rootId } = json<OrgTreeView>(await app.inject({ url: ORG_PATH, headers: { cookie: admin.cookie } }))
  const role = json<RoleView>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: admin.cookie },
    payload: { name: 'OrgStructureOnly', permissions: [permission('org.read'), permission('org.write')] },
  }), 201)
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: admin.cookie },
    payload: { subject: { type: 'user', id: bob.id }, roleId: role.id, scope: { kind: 'organization', nodeId: rootId, reach: 'descendants' } },
  }), 201)
  await bindSystemRole(db, { type: 'user', id: bob.id }, 'DocEditor', { kind: 'organization', nodeId: branchA, reach: 'descendants' })
  // Under BranchA, Bob would gain DocEditor on everything in BranchB.
  const move = await app.inject({ method: 'PATCH', url: `${ORG_PATH}/nodes/${branchB}`, headers: { cookie: bob.cookie }, payload: { parentId: branchA } })
  assert.equal(move.statusCode, 403)
})
