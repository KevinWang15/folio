import assert from 'node:assert/strict'
import test from 'node:test'
import { BINDINGS_PATH, ORG_PATH, ROLES_PATH, USERS_PATH, type ManagedUserView, type OrgTreeView } from '#shared/access.ts'
import { AUDIT_PATH, type AuditLogResponse } from '#shared/audit.ts'
import { permission } from '#shared/capabilities.ts'
import { DOCS_PATH, docPath, type DocumentDetail } from '#shared/documents.ts'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { bindSystemRole } from '../backend/access/roles.ts'
import { createTestHarness, json, TEST_PASSWORD } from './helpers.ts'

test('staff accounts are made without a default password and usernames are unique', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const create = (payload: object) => app.inject({ method: 'POST', url: USERS_PATH, headers: { cookie: admin.cookie }, payload })
  assert.equal(json<ManagedUserView>(await create({ name: 'SSO Only', username: 'ssoonly' }), 201).hasPassword, false)
  assert.equal((await create({ name: 'Another admin', username: 'admin' })).statusCode, 409)
})

test('a delegated user.write grant cannot reset an administrator\'s password', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const admin = await harness.user('admin', { admin: true })
  const globalAdmin = await harness.user('alice')
  await bindSystemRole(db, { type: 'user', id: globalAdmin.id }, 'GlobalAdmin', { kind: 'global' })
  const manager = await harness.user('usermgr')
  const role = json<{ id: string }>(await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: admin.cookie },
    payload: { name: 'UserOps', permissions: [permission('user.read'), permission('user.write')] },
  }), 201)
  json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: { cookie: admin.cookie },
    payload: { subject: { type: 'user', id: manager.id }, roleId: role.id, scope: { kind: 'global' } },
  }), 201)
  for (const target of [admin, globalAdmin]) {
    const reset = await app.inject({
      method: 'PATCH', url: `${USERS_PATH}/${target.id}`, headers: { cookie: manager.cookie }, payload: { password: 'HijackedPassword1!' },
    })
    assert.equal(reset.statusCode, 403)
  }
})

test('taking administration away keeps the person\'s personal space', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const alice = await harness.user('alice')
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie: alice.cookie } }))
  for (const value of [true, false]) {
    json(await app.inject({ method: 'PUT', url: `${USERS_PATH}/${alice.id}/admin`, headers: { cookie: admin.cookie }, payload: { admin: value } }))
  }
  assert.equal((await app.inject({ url: spacePath(personal.id), headers: { cookie: alice.cookie } })).statusCode, 200)
})

test('signing in with SSO claims the password account with the same username', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const bob = await harness.user('bob', { name: 'Bob Author' })
  const claimed = await harness.folio.accounts.provision({
    tenantId: '11111111-1111-4111-8111-111111111111', objectId: '22222222-2222-4222-8222-222222222222',
    name: 'Bob Author', username: 'bob', email: 'bob@folio.local', givenName: 'Bob',
  })
  assert.deepEqual(claimed, { id: bob.id, created: false })
})

test('disabling a user ends their access, and their pages move to someone else before deletion, all audited', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app, accounts } } = harness
  const ada = await harness.user('ada', { admin: true })
  const bob = await harness.user('bob', { name: 'Bob Author' })
  const carol = await harness.user('carol')
  const asAda = { cookie: ada.cookie }
  const identity = {
    tenantId: '11111111-1111-4111-8111-111111111111', objectId: '22222222-2222-4222-8222-222222222222',
    name: 'Bob Author', username: 'bob', email: 'bob@folio.local', givenName: 'Bob',
  }
  await accounts.provision(identity)
  const { secret } = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: bob.cookie }, payload: { name: 'Bob CLI', permissions: { docs: 'read', spaces: 'read' } },
  }), 201)
  const { rootId } = json<OrgTreeView>(await app.inject({ url: ORG_PATH, headers: asAda }))
  const space = json<SpaceSummary>(await app.inject({ method: 'POST', url: SPACES_PATH, headers: asAda, payload: { name: 'Engineering', orgNodeId: rootId } }), 201)
  await bindSystemRole(db, { type: 'user', id: bob.id }, 'SpaceEditor', { kind: 'space', spaceId: space.id })
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: bob.cookie }, payload: { spaceId: space.id, title: 'Bob Architecture Note', markdown: 'Owned by Bob.' },
  }), 201)

  const disabled = json<ManagedUserView>(await app.inject({
    method: 'PATCH', url: `${USERS_PATH}/${bob.id}/status`, headers: asAda, payload: { disabled: true },
  }))
  assert.ok(disabled.disabledAt)
  assert.equal((await app.inject({ url: DOCS_PATH, headers: { cookie: bob.cookie } })).statusCode, 401)
  assert.equal((await app.inject({ url: DOCS_PATH, headers: { authorization: `Bearer ${secret}` } })).statusCode, 401)
  const signIn = await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username: 'bob', password: TEST_PASSWORD } })
  assert.equal(signIn.statusCode, 401)
  await assert.rejects(accounts.provision(identity), /disabled/i)

  assert.equal((await app.inject({ method: 'DELETE', url: `${USERS_PATH}/${bob.id}`, headers: asAda })).statusCode, 409, 'Bob still owns a page')
  const transferred = await app.inject({ method: 'POST', url: `${USERS_PATH}/${bob.id}/transfer-ownership`, headers: asAda, payload: { toUserId: carol.id } })
  assert.equal(json<{ transferredDocuments: number }>(transferred).transferredDocuments, 1)
  assert.equal((await app.inject({ method: 'DELETE', url: `${USERS_PATH}/${bob.id}`, headers: asAda })).statusCode, 204)
  assert.equal(json<DocumentDetail>(await app.inject({ url: docPath(page.id), headers: asAda })).ownerId, carol.id)

  const audit = json<AuditLogResponse>(await app.inject({ url: `${AUDIT_PATH}?targetType=User&targetId=${bob.id}`, headers: asAda }))
  const actions = audit.entries.map(e => e.action)
  for (const action of ['user.disable', 'user.ownership_transfer', 'user.delete'] as const) assert.ok(actions.includes(action), action)
})
