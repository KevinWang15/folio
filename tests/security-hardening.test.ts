import assert from 'node:assert/strict'
import test from 'node:test'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import WebSocket from 'ws'
import * as Y from 'yjs'
import {
  BINDINGS_PATH,
  GROUPS_PATH,
  ROLES_PATH,
  USERS_PATH,
  type GroupView,
  type ManagedUserView,
  type RoleView,
} from '#shared/access.ts'
import { AUDIT_PATH, type AuditLogResponse } from '#shared/audit.ts'
import {
  DOCS_PATH,
  docCommentsPath,
  docPath,
  docSharesPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
} from '#shared/documents.ts'
import { CHANGE_PASSWORD_PATH, IMPERSONATION_PATH, PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import {
  TOKENS_PATH,
  tokenPath,
  tokenRegeneratePath,
  type CreatedTokenResponse,
} from '#shared/tokens.ts'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('security hardening: CSRF, headers, delegated admin guard, groupInUse, share ceiling, XSS export, comment IDOR, WS auth, PAT lifecycle, MCP & audit log', async t => {
  const harness = await createTestHarness({ site: 'http://127.0.0.1:3000' })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const admin = await accounts.setPassword({ username: 'admin', password: 'Password123!', name: 'Admin User' })
  const userMgr = await accounts.setPassword({ username: 'usermgr', password: 'Password123!', name: 'Delegated Manager' })
  const alice = await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice Writer' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Commenter' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: admin.id }, grant.role, grant.place)
    }
  })

  const login = async (username: string, password = 'Password123!') => {
    const res = await app.inject({
      method: 'POST',
      url: PASSWORD_SESSION_PATH,
      payload: { username, password },
    })
    assert.equal(res.statusCode, 200, res.body)
    return extractSessionCookie(res.headers)
  }

  const adminCookie = await login('admin')
  const aliceCookie = await login('alice')
  const bobCookie = await login('bob')

  // 1. Security headers + readiness endpoint
  const readyRes = await app.inject({ method: 'GET', url: '/api/health/ready' })
  assert.equal(readyRes.statusCode, 200)
  assert.equal(readyRes.json<{ status: string }>().status, 'ready')
  assert.equal(readyRes.headers['x-content-type-options'], 'nosniff')
  assert.equal(readyRes.headers['referrer-policy'], 'strict-origin-when-cross-origin')
  assert.ok(String(readyRes.headers['content-security-policy']).includes("frame-ancestors 'self'"))
  assert.ok(readyRes.headers['x-app-commit'])

  // 2. CSRF protection blocks cross-origin & Sec-Fetch-Site: cross-site on cookie mutations
  const badOrigin = await app.inject({
    method: 'PATCH',
    url: '/api/settings',
    headers: { cookie: aliceCookie, origin: 'https://evil.example' },
    payload: { theme: 'dark' },
  })
  assert.equal(badOrigin.statusCode, 403)
  assert.equal(badOrigin.json<{ code: string }>().code, 'badOrigin')

  const crossSite = await app.inject({
    method: 'PATCH',
    url: '/api/settings',
    headers: { cookie: aliceCookie, 'sec-fetch-site': 'cross-site' },
    payload: { theme: 'dark' },
  })
  assert.equal(crossSite.statusCode, 403)
  assert.equal(crossSite.json<{ code: string }>().code, 'badOrigin')

  const sameOrigin = await app.inject({
    method: 'PATCH',
    url: '/api/settings',
    headers: { cookie: aliceCookie, origin: 'http://127.0.0.1:3000' },
    payload: { theme: 'dark' },
  })
  assert.equal(sameOrigin.statusCode, 200)

  // 3. Password change endpoint
  const badPwChange = await app.inject({
    method: 'POST',
    url: CHANGE_PASSWORD_PATH,
    headers: { cookie: aliceCookie },
    payload: { currentPassword: 'WrongPassword!', newPassword: 'NewPassword456!' },
  })
  assert.equal(badPwChange.statusCode, 401)

  const okPwChange = await app.inject({
    method: 'POST',
    url: CHANGE_PASSWORD_PATH,
    headers: { cookie: aliceCookie },
    payload: { currentPassword: 'Password123!', newPassword: 'NewPassword456!' },
  })
  assert.equal(okPwChange.statusCode, 200)
  await login('alice', 'NewPassword456!')

  // 4. Delegated user.write cannot reset a Full Admin's password; createUser rejects duplicate & sets no default password
  const customUserMgrRole = (await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adminCookie },
    payload: {
      name: 'UserOps',
      permissions: [{ capability: 'user.read', conditions: [] }, { capability: 'user.write', conditions: [] }],
    },
  })).json<RoleView>()

  await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: adminCookie },
    payload: { subject: { type: 'user', id: userMgr.id }, roleId: customUserMgrRole.id, scope: { kind: 'global' } },
  })
  const userMgrCookie = await login('usermgr')

  const escalatePw = await app.inject({
    method: 'PATCH',
    url: `${USERS_PATH}/${admin.id}`,
    headers: { cookie: userMgrCookie },
    payload: { password: 'HijackedPassword1!' },
  })
  assert.equal(escalatePw.statusCode, 403)

  const ssoOnly = await app.inject({
    method: 'POST',
    url: USERS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'SSO Only', username: 'ssoonly' },
  })
  assert.equal(ssoOnly.statusCode, 201)
  assert.equal(ssoOnly.json<ManagedUserView>().hasPassword, false)

  // Confirm no default 'ChangeMe123!' password exists
  const tryDefaultPw = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    payload: { username: 'ssoonly', password: 'ChangeMe123!' },
  })
  assert.equal(tryDefaultPw.statusCode, 401)

  // Duplicate username returns 409, never overwrites existing account
  const dupUser = await app.inject({
    method: 'POST',
    url: USERS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Dup Alice', username: 'alice' },
  })
  assert.equal(dupUser.statusCode, 409)

  // 5. setFullAdmin(false) preserves Personal Space bindings
  const alicePersonal = (await app.inject({
    method: 'GET',
    url: `${SPACES_PATH}/personal`,
    headers: { cookie: aliceCookie },
  })).json<SpaceSummary>()

  await app.inject({
    method: 'PUT',
    url: `${USERS_PATH}/${alice.id}/admin`,
    headers: { cookie: adminCookie },
    payload: { admin: true },
  })
  await app.inject({
    method: 'PUT',
    url: `${USERS_PATH}/${alice.id}/admin`,
    headers: { cookie: adminCookie },
    payload: { admin: false },
  })
  const alicePersonalAfter = await app.inject({
    method: 'GET',
    url: `${SPACES_PATH}/${alicePersonal.id}`,
    headers: { cookie: aliceCookie },
  })
  assert.equal(alicePersonalAfter.statusCode, 200)

  // 6. deleteGroup refuses 409 groupInUse when referenced by a role binding
  const grp = (await app.inject({
    method: 'POST',
    url: GROUPS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Locked Team' },
  })).json<GroupView>()

  const roles = (await app.inject({
    method: 'GET',
    url: ROLES_PATH,
    headers: { cookie: adminCookie },
  })).json<{ roles: RoleView[] }>().roles
  const docViewerRole = roles.find(r => r.name === 'DocViewer')!
  const docCommenterRole = roles.find(r => r.name === 'DocCommenter')!

  const aliceDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: aliceCookie },
    payload: {
      spaceId: alicePersonal.id,
      title: 'XSS & Share Test',
      markdown: '# Heading\n\n<script>alert(1)</script>\n\n<img src="x" onerror="alert(2)">\n\n<a href="javascript:alert(3)">BadLink</a>\n\n[Click](javascript:alert(4))\n\nSafe text.',
    },
  })).json<DocumentDetail>()

  const doc2 = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: aliceCookie },
    payload: { spaceId: alicePersonal.id, title: 'Second Doc', markdown: 'Private doc 2' },
  })).json<DocumentDetail>()

  const grpBindingRes = await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: aliceCookie },
    payload: { subject: { type: 'group', id: grp.id }, roleId: docViewerRole.id, scope: { kind: 'document', documentId: aliceDoc.id } },
  })
  assert.equal(grpBindingRes.statusCode, 201, grpBindingRes.body)
  const grpBinding = grpBindingRes.json<{ id: string }>()

  const delInUse = await app.inject({
    method: 'DELETE',
    url: `${GROUPS_PATH}/${grp.id}`,
    headers: { cookie: adminCookie },
  })
  assert.equal(delInUse.statusCode, 409)
  assert.equal(delInUse.json<{ code: string }>().code, 'groupInUse')

  const delBind = await app.inject({ method: 'DELETE', url: `${BINDINGS_PATH}/${grpBinding.id}`, headers: { cookie: aliceCookie } })
  assert.equal(delBind.statusCode, 204)
  const delAfter = await app.inject({ method: 'DELETE', url: `${GROUPS_PATH}/${grp.id}`, headers: { cookie: adminCookie } })
  assert.equal(delAfter.statusCode, 204)

  // 7. Share capability ceiling: sharer without doc.write cannot mint an `editor` link
  const sharerOnlyRole = (await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adminCookie },
    payload: {
      name: 'ReadAndShare',
      permissions: [{ capability: 'doc.read', conditions: [] }, { capability: 'doc.share', conditions: [] }],
    },
  })).json<RoleView>()

  const shareBindRes = await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: aliceCookie },
    payload: { subject: { type: 'user', id: bob.id }, roleId: sharerOnlyRole.id, scope: { kind: 'document', documentId: aliceDoc.id } },
  })
  assert.equal(shareBindRes.statusCode, 201, shareBindRes.body)

  const mintEditorDenied = await app.inject({
    method: 'POST',
    url: docSharesPath(aliceDoc.id),
    headers: { cookie: bobCookie },
    payload: { role: 'editor', accessScope: 'anyone' },
  })
  assert.equal(mintEditorDenied.statusCode, 403)

  const shortPwShare = await app.inject({
    method: 'POST',
    url: docSharesPath(aliceDoc.id),
    headers: { cookie: bobCookie },
    payload: { role: 'viewer', accessScope: 'anyone', password: 'short' },
  })
  assert.equal(shortPwShare.statusCode, 400)

  const mintViewerOk = await app.inject({
    method: 'POST',
    url: docSharesPath(aliceDoc.id),
    headers: { cookie: bobCookie },
    payload: { role: 'viewer', accessScope: 'anyone', password: 'longenoughpw' },
  })
  assert.equal(mintViewerOk.statusCode, 201)
  assert.ok(mintViewerOk.json<CreatedShareLinkResponse>().token)

  // 8. HTML export XSS sanitization
  const htmlExport = await app.inject({
    method: 'GET',
    url: `${docPath(aliceDoc.id)}/export?format=html`,
    headers: { cookie: aliceCookie },
  })
  assert.equal(htmlExport.statusCode, 200)
  assert.ok(!htmlExport.body.includes('<script>'))
  assert.ok(!htmlExport.body.includes('onerror='))
  assert.ok(!htmlExport.body.includes('javascript:'))
  assert.ok(htmlExport.body.includes('Safe text.'))
  assert.ok(String(htmlExport.headers['content-security-policy']).includes("default-src 'none'"))
  assert.ok(String(htmlExport.headers['content-security-policy']).includes('sandbox'))

  // 9. Comment cross-doc IDOR protection & non-anchored comment preservation
  const commentBindRes = await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: aliceCookie },
    payload: { subject: { type: 'user', id: bob.id }, roleId: docCommenterRole.id, scope: { kind: 'document', documentId: aliceDoc.id } },
  })
  assert.equal(commentBindRes.statusCode, 201, commentBindRes.body)

  const doc2Thread = (await app.inject({
    method: 'POST',
    url: docCommentsPath(doc2.id),
    headers: { cookie: aliceCookie },
    payload: { quoteText: 'secret', body: 'Doc 2 private comment' },
  })).json<{ id: string }>()

  // Cross-doc reply must fail 404
  const crossReply = await app.inject({
    method: 'POST',
    url: `${docCommentsPath(aliceDoc.id)}/${doc2Thread.id}/replies`,
    headers: { cookie: aliceCookie },
    payload: { body: 'Injected cross-doc reply' },
  })
  assert.equal(crossReply.statusCode, 404)

  // Cross-doc syncFromEditor attempting to overwrite doc2's threadId on aliceDoc must fail 403
  const crossSync = await app.inject({
    method: 'PUT',
    url: `${docCommentsPath(aliceDoc.id)}/sync`,
    headers: { cookie: bobCookie },
    payload: {
      threads: [{
        id: doc2Thread.id,
        quoteText: 'hijack',
        status: 'open',
        messages: [{ id: 'm_hijack', authorName: 'Bob', body: 'hijacked' }],
      }],
    },
  })
  assert.equal(crossSync.statusCode, 403)

  // REST non-anchored comment on aliceDoc survives empty editor sync
  const restComment = (await app.inject({
    method: 'POST',
    url: docCommentsPath(aliceDoc.id),
    headers: { cookie: aliceCookie },
    payload: { quoteText: 'Safe text', body: 'Created via REST API' },
  })).json<{ id: string }>()

  const emptyEditorSync = await app.inject({
    method: 'PUT',
    url: `${docCommentsPath(aliceDoc.id)}/sync`,
    headers: { cookie: aliceCookie },
    payload: { threads: [] },
  })
  assert.equal(emptyEditorSync.statusCode, 204)
  const remaining = (await app.inject({
    method: 'GET',
    url: docCommentsPath(aliceDoc.id),
    headers: { cookie: aliceCookie },
  })).json<{ threads: Array<{ id: string }> }>().threads
  assert.ok(remaining.some(th => th.id === restComment.id))

  // 10. Collab WS: bad Origin rejected (403) & commenter cannot mutate CRDT document
  folio.collab.attach(app.server)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const wsBase = address.replace(/^http/, 'ws')

  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws/docs/${aliceDoc.id}`, {
      headers: { cookie: bobCookie, origin: 'https://evil.example' },
    })
    ws.on('error', () => undefined)
    ws.on('unexpected-response', (_req, res) => {
      assert.equal(res.statusCode, 403)
      res.resume()
      resolve()
    })
    ws.on('open', () => {
      ws.close()
      reject(new Error('Expected bad Origin WS upgrade to fail with 403'))
    })
  })

  // Commenter Bob connects cleanly with valid Origin and tries to push a Yjs update -> ignored
  await new Promise<void>((resolve, reject) => {
    const ws = new WebSocket(`${wsBase}/ws/docs/${aliceDoc.id}`, {
      headers: { cookie: bobCookie, origin: 'http://127.0.0.1:3000' },
    })
    ws.on('error', reject)
    ws.on('open', () => {
      const attackerDoc = new Y.Doc()
      attackerDoc.getText('content').insert(0, 'UNAUTHORIZED_MUTATION')
      const update = Y.encodeStateAsUpdate(attackerDoc)
      const enc = encoding.createEncoder()
      encoding.writeVarUint(enc, 0) // messageSync
      syncProtocol.writeUpdate(enc, update)
      ws.send(encoding.toUint8Array(enc))
      setTimeout(() => {
        ws.close()
        resolve()
      }, 150)
    })
  })

  const { rows: [docRow] } = await db.query<{ yjsState: Buffer | null }>(
    'SELECT yjs_state AS "yjsState" FROM documents WHERE id = $1',
    [aliceDoc.id],
  )
  if (docRow?.yjsState) {
    const checkDoc = new Y.Doc()
    Y.applyUpdate(checkDoc, new Uint8Array(docRow.yjsState))
    assert.ok(!checkDoc.getText('content').toString().includes('UNAUTHORIZED_MUTATION'))
  }

  // 11. PAT edit, rotate, settings parity, and MCP auth enforcement
  const emptyPermPat = await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: aliceCookie },
    payload: { name: 'Empty', permissions: {} },
  })
  assert.equal(emptyPermPat.statusCode, 400)

  const patRes = await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: aliceCookie },
    payload: { name: 'Automation', description: 'CI sync', permissions: { settings: 'read', docs: 'read' } },
  })
  assert.equal(patRes.statusCode, 201)
  const pat = patRes.json<CreatedTokenResponse>()

  // PAT with settings:read can read settings, cannot write settings
  const patSettingsRead = await app.inject({
    method: 'GET',
    url: '/api/settings',
    headers: { authorization: `Bearer ${pat.secret}` },
  })
  assert.equal(patSettingsRead.statusCode, 200)

  const patSettingsWrite = await app.inject({
    method: 'PATCH',
    url: '/api/settings',
    headers: { authorization: `Bearer ${pat.secret}` },
    payload: { theme: 'light' },
  })
  assert.equal(patSettingsWrite.statusCode, 403)

  // Edit & regenerate PAT
  const patchedPat = await app.inject({
    method: 'PATCH',
    url: tokenPath(pat.token.id),
    headers: { cookie: aliceCookie },
    payload: { name: 'Automation v2', description: 'Updated', permissions: { settings: 'write', docs: 'read' } },
  })
  assert.equal(patchedPat.statusCode, 200)

  const regenPat = (await app.inject({
    method: 'POST',
    url: tokenRegeneratePath(pat.token.id),
    headers: { cookie: aliceCookie },
  })).json<CreatedTokenResponse>()
  assert.notEqual(regenPat.secret, pat.secret)

  // Old secret immediately invalid, new secret works for settings:write
  const oldSecretRes = await app.inject({
    method: 'GET',
    url: '/api/settings',
    headers: { authorization: `Bearer ${pat.secret}` },
  })
  assert.equal(oldSecretRes.statusCode, 401)

  const newSecretWrite = await app.inject({
    method: 'PATCH',
    url: '/api/settings',
    headers: { authorization: `Bearer ${regenPat.secret}` },
    payload: { theme: 'light' },
  })
  assert.equal(newSecretWrite.statusCode, 200)

  // MCP rejects unauthenticated and invalid Bearer tokens
  const mcpAnon = await app.inject({ method: 'POST', url: '/mcp', payload: {} })
  assert.equal(mcpAnon.statusCode, 401)
  const mcpBad = await app.inject({ method: 'POST', url: '/mcp', headers: { authorization: 'Bearer flpat_invalid' }, payload: {} })
  assert.equal(mcpBad.statusCode, 401)

  // 12. Audit log records actions & enforces audit.read
  await app.inject({
    method: 'PUT',
    url: IMPERSONATION_PATH,
    headers: { cookie: adminCookie },
    payload: { userId: alice.id },
  })
  await app.inject({ method: 'DELETE', url: IMPERSONATION_PATH, headers: { cookie: adminCookie } })

  const aliceAudit = await app.inject({ method: 'GET', url: AUDIT_PATH, headers: { cookie: aliceCookie } })
  assert.equal(aliceAudit.statusCode, 403)

  const adminAudit = await app.inject({ method: 'GET', url: `${AUDIT_PATH}?limit=50`, headers: { cookie: adminCookie } })
  assert.equal(adminAudit.statusCode, 200)
  const actions = new Set(adminAudit.json<AuditLogResponse>().entries.map(e => e.action))
  assert.ok(actions.has('auth.login'))
  assert.ok(actions.has('auth.impersonate_start'))
  assert.ok(actions.has('document.share_create'))
  assert.ok(actions.has('token.create'))
})
