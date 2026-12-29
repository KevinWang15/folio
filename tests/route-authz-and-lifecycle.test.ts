import '../backend/env.ts'
import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { registerRouteAuthz } from '../backend/auth/routeAuthz.ts'
import { transaction } from '../backend/db.ts'
import { ORG_PATH, USERS_PATH, type ManagedUserView, type OrgTreeView } from '../shared/access.ts'
import { AI_CONVERSATIONS_PATH, AI_KEYS_PATH } from '../shared/ai.ts'
import { AUDIT_PATH, type AuditLogResponse } from '../shared/audit.ts'
import { DOCS_PATH, type DocumentDetail } from '../shared/documents.ts'
import { IMPERSONATION_PATH, PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '../shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '../shared/tokens.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('declarative route authz registry is fail-closed and pins public/reader boundaries', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())

  // 1. Every registered route has an explicit policy and the exact public/reader surface is pinned.
  const routes = harness.folio.registeredRoutes
  assert.ok(routes.length >= 60, `Expected >= 60 registered API/MCP routes, got ${routes.length}`)

  const publicRoutes = routes
    .filter(r => r.policy.kind === 'public')
    .map(r => `${r.method} ${r.url}`)
    .sort()
  assert.deepEqual(publicRoutes, [
    'DELETE /api/session',
    'DELETE /mcp',
    'GET /api/health/ready',
    'GET /api/session',
    'GET /health',
    'GET /help/:slug(^[a-z0-9][a-z0-9-]*).md',
    'GET /llms-full.txt',
    'GET /llms.txt',
    'GET /mcp',
    'GET /oauth/callback',
    'GET /oauth/login',
    'POST /api/session/password',
  ])

  // 2. Registering an unguarded /api/* route without config: routeAccess.* throws at boot!
  const unguarded = Fastify()
  registerRouteAuthz(unguarded, harness.folio.authn, '')
  assert.throws(() => {
    unguarded.get('/api/accidental-leak', async () => ({ leaked: true }))
  }, /must declare config: routeAccess/)
  await unguarded.close()
})

test('OIDC claiming for password users, user disable + ownership transfer, impersonation isolation, and audit target filters', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Admin' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Author' })
  const carol = await accounts.setPassword({ username: 'carol', password: 'Password123!', name: 'Carol Maintainer' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: ada.id }, grant.role, grant.place)
    }
  })

  const login = async (username: string) => {
    const res = await app.inject({
      method: 'POST',
      url: PASSWORD_SESSION_PATH,
      payload: { username, password: 'Password123!' },
    })
    assert.equal(res.statusCode, 200)
    assert.ok(res.headers['x-request-id'], 'Every response should carry X-Request-Id')
    return extractSessionCookie(res.headers)
  }

  // 1. Pre-session login CSRF check rejects cross-origin password login
  const badLogin = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    headers: { origin: 'https://evil.example' },
    payload: { username: 'ada', password: 'Password123!' },
  })
  assert.equal(badLogin.statusCode, 403)

  const adaCookie = await login('ada')
  const bobCookie = await login('bob')

  // 2. OIDC claiming works cleanly for an existing local-password user (no PG 23505 crash!)
  const oidcTenant = '11111111-1111-4111-8111-111111111111'
  const oidcBobObject = '22222222-2222-4222-8222-222222222222'
  const claimed = await accounts.provision({
    tenantId: oidcTenant,
    objectId: oidcBobObject,
    name: 'Bob Author',
    username: 'bob',
    email: 'bob@folio.local',
    givenName: 'Bob',
  })
  assert.equal(claimed.id, bob.id)
  assert.equal(claimed.created, false)

  // 3. Impersonation isolation: impersonator cannot inspect target's PATs or AI conversations/keys
  const bobTok = await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: bobCookie },
    payload: { name: 'Bob CLI', permissions: { docs: 'read', spaces: 'read' } },
  })
  assert.equal(bobTok.statusCode, 201)
  const bobPatSecret = bobTok.json<CreatedTokenResponse>().secret

  const bobConv = await app.inject({
    method: 'PUT',
    url: `${AI_CONVERSATIONS_PATH}/conv-bob-private`,
    headers: { cookie: bobCookie },
    payload: { title: 'Private', draft: '', messages: [], headId: null, updatedAt: Date.now() },
  })
  assert.equal(bobConv.statusCode, 204)

  const startImp = await app.inject({
    method: 'PUT',
    url: IMPERSONATION_PATH,
    headers: { cookie: adaCookie },
    payload: { userId: bob.id },
  })
  assert.equal(startImp.statusCode, 200)

  assert.equal((await app.inject({ method: 'GET', url: TOKENS_PATH, headers: { cookie: adaCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { cookie: adaCookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'GET', url: AI_CONVERSATIONS_PATH, headers: { cookie: adaCookie } })).statusCode, 403)
  assert.equal(
    (await app.inject({ method: 'DELETE', url: `${AI_CONVERSATIONS_PATH}/conv-bob-private`, headers: { cookie: adaCookie } })).statusCode,
    403,
  )

  await app.inject({ method: 'DELETE', url: IMPERSONATION_PATH, headers: { cookie: adaCookie } })

  // 4. Create a Wiki doc owned by Bob so deletion hits ON DELETE RESTRICT until ownership transfer
  const orgTree = (await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie: adaCookie } })).json<OrgTreeView>()
  const space = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'Engineering', orgNodeId: orgTree.rootId },
  })).json<SpaceSummary>()

  // Give Bob doc.create on space via SpaceEditor role
  const roles = (await app.inject({ method: 'GET', url: '/api/access/roles', headers: { cookie: adaCookie } })).json<{ roles: Array<{ id: string; name: string }> }>().roles
  const spaceEditor = roles.find(r => r.name === 'SpaceEditor')!
  const bindRes = await app.inject({
    method: 'POST',
    url: '/api/access/bindings',
    headers: { cookie: adaCookie },
    payload: { subject: { type: 'user', id: bob.id }, roleId: spaceEditor.id, scope: { kind: 'space', spaceId: space.id } },
  })
  assert.equal(bindRes.statusCode, 201)

  const bobDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: bobCookie },
    payload: { spaceId: space.id, title: 'Bob Architecture Note', markdown: '# Note\nOwned by Bob.' },
  })).json<DocumentDetail>()
  assert.ok(bobDoc.id)

  // 5. Disable Bob: revokes sessions + PATs, blocks password & OIDC login, preserves docs
  const disableRes = await app.inject({
    method: 'PATCH',
    url: `${USERS_PATH}/${bob.id}/status`,
    headers: { cookie: adaCookie },
    payload: { disabled: true },
  })
  assert.equal(disableRes.statusCode, 200)
  assert.ok(disableRes.json<ManagedUserView>().disabledAt)

  // Bob's session & PAT immediately stop working
  assert.equal((await app.inject({ method: 'GET', url: DOCS_PATH, headers: { cookie: bobCookie } })).statusCode, 401)
  assert.equal((await app.inject({ method: 'GET', url: DOCS_PATH, headers: { authorization: `Bearer ${bobPatSecret}` } })).statusCode, 401)
  // Password & OIDC sign-in both rejected while disabled
  assert.equal(
    (await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username: 'bob', password: 'Password123!' } })).statusCode,
    401,
  )
  await assert.rejects(
    () => accounts.provision({ tenantId: oidcTenant, objectId: oidcBobObject, name: 'Bob Author', username: 'bob', email: 'bob@folio.local', givenName: 'Bob' }),
    /disabled/i,
  )

  // 6. Transfer Bob's ownership to Carol, then cleanly delete Bob!
  const blockedDelete = await app.inject({ method: 'DELETE', url: `${USERS_PATH}/${bob.id}`, headers: { cookie: adaCookie } })
  assert.equal(blockedDelete.statusCode, 409)

  const transferRes = await app.inject({
    method: 'POST',
    url: `${USERS_PATH}/${bob.id}/transfer-ownership`,
    headers: { cookie: adaCookie },
    payload: { toUserId: carol.id },
  })
  assert.equal(transferRes.statusCode, 200)
  assert.ok(transferRes.json<{ transferredDocuments: number }>().transferredDocuments >= 1)

  const delRes = await app.inject({ method: 'DELETE', url: `${USERS_PATH}/${bob.id}`, headers: { cookie: adaCookie } })
  assert.equal(delRes.statusCode, 204)

  // Document still exists and is now owned by Carol
  const docAfter = (await app.inject({ method: 'GET', url: `${DOCS_PATH}/${bobDoc.id}`, headers: { cookie: adaCookie } })).json<DocumentDetail>()
  assert.equal(docAfter.ownerId, carol.id)

  // 7. Audit targetType/targetId filter finds Bob's lifecycle events
  const auditRes = (await app.inject({
    method: 'GET',
    url: `${AUDIT_PATH}?targetType=User&targetId=${bob.id}`,
    headers: { cookie: adaCookie },
  })).json<AuditLogResponse>()
  const actions = auditRes.entries.map(e => e.action)
  assert.ok(actions.includes('user.disable'))
  assert.ok(actions.includes('user.ownership_transfer'))
  assert.ok(actions.includes('user.delete'))
})
