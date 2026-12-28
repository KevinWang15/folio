import assert from 'node:assert/strict'
import test from 'node:test'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import {
  BINDINGS_PATH,
  EXPLAIN_PATH,
  GROUPS_PATH,
  ORG_PATH,
  ROLES_PATH,
  USERS_PATH,
  type ExplainResponse,
  type OrgTreeView,
  type RoleView,
} from '../shared/access.ts'
import {
  IMPERSONATION_PATH,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  type Session,
} from '../shared/session.ts'
import { TOKENS_PATH, tokenPath, type CreatedTokenResponse } from '../shared/tokens.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('auth, impersonation, PAT scopes, and 4-scope RBAC end-to-end', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const admin = await accounts.setPassword({ username: 'admin', password: 'Password123!', name: 'Admin User' })
  const member = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Member' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: admin.id }, grant.role, grant.place)
    }
  })

  // 1. Wrong password -> 401
  const badLogin = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'admin', password: 'WrongPassword!' },
  })
  assert.equal(badLogin.statusCode, 401)

  // 2. Valid login sets HttpOnly cookie & returns abilities
  const adminLogin = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'admin', password: 'Password123!' },
  })
  assert.equal(adminLogin.statusCode, 200)
  const adminCookie = extractSessionCookie(adminLogin.headers)
  const adminSession = adminLogin.json<Session>()
  assert.equal(adminSession.user?.username, 'admin')
  assert.ok(adminSession.abilities.global.includes('user.impersonate'))

  // 3. Impersonation start & stop
  const impStart = await app.inject({
    method: 'PUT',
    url: IMPERSONATION_PATH,
    headers: { cookie: adminCookie },
    payload: { userId: member.id },
  })
  assert.equal(impStart.statusCode, 200)
  const impSession = impStart.json<Session>()
  assert.equal(impSession.user?.id, member.id)
  assert.equal(impSession.impersonator?.id, admin.id)
  // While impersonating Bob, effective abilities are Bob's (cannot read admin users)
  assert.equal(impSession.abilities.global.includes('user.write'), false)

  const impStop = await app.inject({
    method: 'DELETE',
    url: IMPERSONATION_PATH,
    headers: { cookie: adminCookie },
  })
  assert.equal(impStop.statusCode, 200)
  const restored = impStop.json<Session>()
  assert.equal(restored.user?.id, admin.id)
  assert.equal(restored.impersonator, undefined)

  // Non-admin cannot impersonate
  const bobLogin = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'bob', password: 'Password123!' },
  })
  const bobCookie = extractSessionCookie(bobLogin.headers)
  const bobImp = await app.inject({
    method: 'PUT',
    url: IMPERSONATION_PATH,
    headers: { cookie: bobCookie },
    payload: { userId: admin.id },
  })
  assert.equal(bobImp.statusCode, 403)

  // 4. Personal Access Token creation, scope enforcement, and revocation
  const patRes = await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Read Only Docs', permissions: { docs: 'read', spaces: 'read' }, expiresInDays: 30 },
  })
  assert.equal(patRes.statusCode, 201)
  const pat = patRes.json<CreatedTokenResponse>()
  assert.ok(pat.secret.startsWith('flpat_'))

  // Bearer token can read session (reports scoped permissions)
  const patSession = await app.inject({
    method: 'GET',
    url: SESSION_PATH,
    headers: { authorization: `Bearer ${pat.secret}` },
  })
  assert.equal(patSession.statusCode, 200)
  assert.equal(patSession.json<Session>().permissions?.docs, 'read')

  // Home totals include personal favorites and require that scope as well.
  const bearer = { authorization: `Bearer ${pat.secret}` }
  assert.equal((await app.inject({ url: '/api/docs?view=recent', headers: bearer })).statusCode, 200)
  assert.equal((await app.inject({ url: '/api/docs?view=recent&counts=home', headers: bearer })).statusCode, 403)

  // Bearer token with only docs:read cannot write access routes -> 403
  const patForbidden = await app.inject({
    method: 'POST',
    url: GROUPS_PATH,
    headers: { authorization: `Bearer ${pat.secret}` },
    payload: { name: 'Blocked Group' },
  })
  assert.equal(patForbidden.statusCode, 403)

  // Revoke token -> subsequent Bearer call fails with 401
  const revokeRes = await app.inject({
    method: 'DELETE',
    url: tokenPath(pat.token.id),
    headers: { cookie: adminCookie },
  })
  assert.equal(revokeRes.statusCode, 204)

  const afterRevoke = await app.inject({
    method: 'GET',
    url: USERS_PATH,
    headers: { authorization: `Bearer ${pat.secret}` },
  })
  assert.equal(afterRevoke.statusCode, 401)

  // 5. Organization hierarchy, Custom Role, Group + Manager, Bindings & Policy Explainer
  const orgRes = await app.inject({ method: 'GET', url: ORG_PATH, headers: { cookie: adminCookie } })
  assert.equal(orgRes.statusCode, 200)
  const orgTree = orgRes.json<OrgTreeView>()

  const engRes = await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adminCookie },
    payload: { parentId: orgTree.rootId, name: 'R&D' },
  })
  assert.equal(engRes.statusCode, 201)
  const engNode = engRes.json<OrgTreeView>().nodes.find(n => n.name === 'R&D')!
  assert.ok(engNode)

  const roleRes = await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adminCookie },
    payload: {
      name: 'CustomDocReviewer',
      description: 'Read and suggest edits only',
      permissions: [
        { capability: 'doc.read', conditions: [] },
        { capability: 'doc.suggest', conditions: [] },
      ],
    },
  })
  assert.equal(roleRes.statusCode, 201)
  const customRole = roleRes.json<RoleView>()

  const grpRes = await app.inject({
    method: 'POST',
    url: GROUPS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Reviewers' },
  })
  assert.equal(grpRes.statusCode, 201)
  const grp = grpRes.json<{ id: string }>()

  await app.inject({
    method: 'PUT',
    url: `${GROUPS_PATH}/${grp.id}/members/${member.id}`,
    headers: { cookie: adminCookie },
  })

  const bindRes = await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: adminCookie },
    payload: {
      subject: { type: 'group', id: grp.id },
      roleId: customRole.id,
      scope: { kind: 'organization', nodeId: engNode.id, reach: 'descendants' },
    },
  })
  assert.equal(bindRes.statusCode, 201)

  // A manager condition cannot grant global authority without a group to check.
  const manager = await app.inject({
    url: `${EXPLAIN_PATH}?userId=${member.id}&capability=group.write&kind=global`,
    headers: { cookie: adminCookie },
  })
  assert.equal(manager.statusCode, 200)
  assert.equal(manager.json<ExplainResponse>().conditional, true)
  assert.equal(manager.json<ExplainResponse>().allowed, false)
  const incomplete = await app.inject({
    method: 'POST', url: ROLES_PATH, headers: { cookie: adminCookie },
    payload: { name: 'Incomplete', permissions: [{ capability: 'doc.read' }] },
  })
  assert.equal(incomplete.statusCode, 400)

  // Bob has no global user administration grant.
  const explainDenied = await app.inject({
    method: 'GET',
    url: `${EXPLAIN_PATH}?userId=${member.id}&capability=user.write&kind=global`,
    headers: { cookie: adminCookie },
  })
  assert.equal(explainDenied.statusCode, 200)
  assert.equal(explainDenied.json<ExplainResponse>().allowed, false)

  // 6. Server-persisted branching Ask AI ConversationStore round-trip (gated by ai.use)
  const saveConv = await app.inject({
    method: 'PUT',
    url: '/api/ai/conversations/conv_branch_test',
    headers: { cookie: bobCookie },
    payload: {
      title: 'Architecture Q&A',
      draft: '',
      headId: 'm2',
      updatedAt: Date.now(),
      messages: [
        { message: { id: 'm1', role: 'user', content: [{ type: 'text', text: 'Summarize RFC' }] }, parentId: null },
        { message: { id: 'm2', role: 'assistant', content: [{ type: 'text', text: 'Summary here.' }] }, parentId: 'm1' },
      ],
    },
  })
  assert.equal(saveConv.statusCode, 204)

  const listConv = await app.inject({
    method: 'GET',
    url: '/api/ai/conversations',
    headers: { cookie: bobCookie },
  })
  assert.equal(listConv.statusCode, 200)
  const savedList = listConv.json<{ conversations: Array<{ id: string; headId: string | null; messages: unknown[] }> }>()
  assert.equal(savedList.conversations[0]?.id, 'conv_branch_test')
  assert.equal(savedList.conversations[0]?.headId, 'm2')
  assert.equal(savedList.conversations[0]?.messages.length, 2)

  // Admin cannot see Bob's private AI conversation
  const adminConv = await app.inject({
    method: 'GET',
    url: '/api/ai/conversations',
    headers: { cookie: adminCookie },
  })
  assert.equal(adminConv.json<{ conversations: unknown[] }>().conversations.length, 0)
})
