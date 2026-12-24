import assert from 'node:assert/strict'
import test from 'node:test'
import { AI_KEYS_PATH } from '#shared/ai.ts'
import { AUDIT_PATH } from '#shared/audit.ts'
import { BINDINGS_PATH, ROLES_PATH, USERS_PATH } from '#shared/access.ts'
import { permission } from '#shared/capabilities.ts'
import {
  DOCS_PATH,
  SHARES_RESOLVE_PATH,
  TEMPLATES_PATH,
  docCommentsPath,
  docContentPath,
  docPath,
  docSharesPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
  type DocumentSummary,
} from '#shared/documents.ts'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '#shared/notifications.ts'
import { extractHeadings, markdownParagraphText, markdownText } from '#shared/markdown.ts'
import { IMPERSONATION_PATH, PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { applyPatch } from '#shared/textPatch.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { sanitizeExportHtml } from '../backend/lib/sanitizeHtml.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('sanitizeExportHtml blocks HTML5 /-delimited XSS and out-of-range numeric entities', () => {
  const payload = [
    '<div><img/src=x/onerror=alert(1)></div>',
    '<div><details/open/ontoggle=alert(1)>hi</details></div>',
    '<a/href=javascript:alert(1)>click</a>',
    '<a href="&#9999999;">bad-entity</a>',
    '<a href="&#x6a;&#x61;vascript:alert(1)">hex-js</a>',
    '<script/src=https://evil.test/x.js></script>',
    '<a href="https://example.com/ok">ok</a>',
  ].join('\n')

  const clean = sanitizeExportHtml(payload)
  assert.doesNotMatch(clean, /onerror/i)
  assert.doesNotMatch(clean, /ontoggle/i)
  assert.doesNotMatch(clean, /javascript:/i)
  assert.doesNotMatch(clean, /<script/i)
  assert.match(clean, /href="https:\/\/example\.com\/ok"/)
})

test('markdownText preserves snake_case, extractHeadings handles nested fences, and textPatch rejects empty/ambiguous hunks', () => {
  assert.equal(markdownText('Configure `DATABASE_URL` and yjs_state with _emphasis_.'), 'Configure DATABASE_URL and yjs_state with emphasis.')
  const para = markdownParagraphText('First paragraph.\n\nSecond paragraph.')
  assert.equal(para, 'First paragraph.\n\nSecond paragraph.')

  const mdWithNestedFence = [
    '# Real One',
    '````md',
    '```',
    '# Inside Nested Fence',
    '```',
    '````',
    '## Real Two',
  ].join('\n')
  const headings = extractHeadings(mdWithNestedFence)
  assert.deepEqual(headings.map(h => h.text), ['Real One', 'Real Two'])

  // Empty-old trailing blank line must not silently prepend at line 0
  const badPrepend = applyPatch('line1\nline2', '*** Begin Patch\n@@ line1\n+hello\n\n*** End Patch')
  assert.equal(badPrepend.ok, false)

  // Duplicate @@ anchor must be rejected as ambiguous
  const dupAnchor = applyPatch('## Notes\nfoo\n## Notes\nbar', '*** Begin Patch\n@@ ## Notes\n-foo\n+baz\n*** End Patch')
  assert.equal(dupAnchor.ok, false)
})

test('audit hardening: delegated privilege guards, credential isolation, share unlock cookie, comment authorship, attachments Range & epoch conflicts', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)
  const admin = await accounts.setPassword({ username: 'admin', password: 'Password123!', name: 'Admin' })
  const helper = await accounts.setPassword({ username: 'helper', password: 'Password123!', name: 'Helper' })
  const alice = await accounts.setPassword({ username: 'alice', password: 'Password123!', name: 'Alice' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: admin.id }, grant.role, grant.place)
    }
    // Give alice GlobalAdmin ONLY (not full admin because no root OrgAdmin)
    await bindSystemRole(client, { type: 'user', id: alice.id }, 'GlobalAdmin', { kind: 'global' })
  })

  const login = async (username: string) =>
    extractSessionCookie(
      (await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username, password: 'Password123!' } })).headers,
    )

  const adminCookie = await login('admin')
  const helperCookie = await login('helper')
  const bobCookie = await login('bob')

  // 1. Grant helper a delegated custom global role with user.impersonate + role.write + user.write
  const delRole = (await app.inject({
    method: 'POST',
    url: ROLES_PATH,
    headers: { cookie: adminCookie },
    payload: {
      name: 'DelegatedOps',
      description: 'Delegated ops',
      permissions: [
        permission('user.read'),
        permission('user.write'),
        permission('user.impersonate'),
        permission('role.read'),
        permission('role.write'),
      ],
    },
  })).json<{ id: string }>()
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: BINDINGS_PATH,
      headers: { cookie: adminCookie },
      payload: { subject: { type: 'user', id: helper.id }, roleId: delRole.id, scope: { kind: 'global' } },
    })).statusCode,
    201,
  )

  // Delegated user.impersonate CANNOT impersonate Full Admin or GlobalAdmin-only account
  assert.equal(
    (await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: helperCookie }, payload: { userId: admin.id } })).statusCode,
    403,
  )
  assert.equal(
    (await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: helperCookie }, payload: { userId: alice.id } })).statusCode,
    403,
  )
  // Delegated user.write CANNOT reset password on GlobalAdmin-only account (alice)
  assert.equal(
    (await app.inject({ method: 'PATCH', url: `${USERS_PATH}/${alice.id}`, headers: { cookie: helperCookie }, payload: { password: 'NewPassword123!' } })).statusCode,
    403,
  )
  // Delegated role.write CANNOT mutate permissions on an already-bound custom role
  assert.equal(
    (await app.inject({
      method: 'PATCH',
      url: `${ROLES_PATH}/${delRole.id}`,
      headers: { cookie: helperCookie },
      payload: { permissions: [permission('global-binding.write')] },
    })).statusCode,
    403,
  )

  // 2. Credential isolation: impersonator cannot read/write /api/ai/keys or mint PATs; PAT cannot read /api/ai/keys
  assert.equal(
    (await app.inject({
      method: 'PUT',
      url: AI_KEYS_PATH,
      headers: { cookie: bobCookie },
      payload: { providerId: 'compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-bob-secret', model: 'gpt-4o-mini' },
    })).statusCode,
    200,
  )
  const bobPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: bobCookie },
    payload: { name: 'AI PAT', permissions: { ai: 'write', docs: 'read' } },
  })).json<CreatedTokenResponse>()
  assert.equal(
    (await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { authorization: `Bearer ${bobPat.secret}` } })).statusCode,
    403,
  )

  // Admin impersonating bob cannot dump bob's AI key or mint a persistent PAT as bob
  assert.equal(
    (await app.inject({ method: 'PUT', url: IMPERSONATION_PATH, headers: { cookie: adminCookie }, payload: { userId: bob.id } })).statusCode,
    200,
  )
  assert.equal((await app.inject({ method: 'GET', url: AI_KEYS_PATH, headers: { cookie: adminCookie } })).statusCode, 403)
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: TOKENS_PATH,
      headers: { cookie: adminCookie },
      payload: { name: 'Backdoor', permissions: { docs: 'write' } },
    })).statusCode,
    403,
  )
  await app.inject({ method: 'DELETE', url: IMPERSONATION_PATH, headers: { cookie: adminCookie } })

  // 3. Malformed JSON body -> 400 invalidInput (not 500), malformed audit cursor -> 400 invalidInput
  const badJson = await app.inject({
    method: 'POST',
    url: PASSWORD_SESSION_PATH,
    headers: { 'content-type': 'application/json' },
    payload: '{not valid json',
  })
  assert.equal(badJson.statusCode, 400)
  assert.equal(badJson.json<{ code: string }>().code, 'invalidInput')

  const badCursor = await app.inject({
    method: 'GET',
    url: `${AUDIT_PATH}?cursor=not-a-date|not-a-uuid`,
    headers: { cookie: adminCookie },
  })
  assert.equal(badCursor.statusCode, 400)

  // 4. Child-org restricted space, breadcrumbs filtering, template space authz, trash visibility, stale epoch conflict
  const { rows: [rootOrg] } = await db.query<{ id: string }>('SELECT org_root() AS id')
  const { rows: [secretOrg] } = await db.query<{ id: string }>(
    'INSERT INTO org_nodes (parent_id, name) VALUES ($1, $2) RETURNING id',
    [rootOrg.id, 'SecretOrg'],
  )
  const space = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adminCookie },
    payload: { name: '中文空间', orgNodeId: secretOrg.id },
  })).json<SpaceSummary>()

  // Outsider bob cannot inject template into admin's space
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: TEMPLATES_PATH,
      headers: { cookie: bobCookie },
      payload: { title: 'Injected', markdown: 'hi', spaceId: space.id },
    })).statusCode,
    403,
  )

  const parentDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adminCookie },
    payload: { spaceId: space.id, title: 'Secret Parent Folder', markdown: 'parent' },
  })).json<DocumentDetail>()
  const childDoc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adminCookie },
    payload: { spaceId: space.id, parentId: parentDoc.id, title: 'Shared Child', markdown: 'hello' },
  })).json<DocumentDetail>()

  // Grant bob direct DocCommenter on childDoc ONLY (cannot read parentDoc)
  const rolesRes = (await app.inject({ method: 'GET', url: ROLES_PATH, headers: { cookie: adminCookie } })).json<{ roles: Array<{ id: string; name: string }> }>()
  const commenterRole = rolesRes.roles.find(r => r.name === 'DocCommenter')!
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: BINDINGS_PATH,
      headers: { cookie: adminCookie },
      payload: { subject: { type: 'user', id: bob.id }, roleId: commenterRole.id, scope: { kind: 'document', documentId: childDoc.id } },
    })).statusCode,
    201,
  )

  // Breadcrumbs must NOT leak Secret Parent Folder title to bob
  const bobChild = (await app.inject({ method: 'GET', url: docPath(childDoc.id), headers: { cookie: bobCookie } })).json<DocumentDetail>()
  assert.equal(bobChild.breadcrumbs.length, 0)

  // 5. Comment authorship & anti-tampering
  const adminThread = (await app.inject({
    method: 'POST',
    url: docCommentsPath(childDoc.id),
    headers: { cookie: adminCookie },
    payload: { body: 'Admin review note', quoteText: 'hello' },
  })).json<{ id: string; messages: Array<{ id: string }> }>()

  // Bob cannot delete admin's thread (403)
  assert.equal(
    (await app.inject({ method: 'DELETE', url: `${docCommentsPath(childDoc.id)}/${adminThread.id}`, headers: { cookie: bobCookie } })).statusCode,
    403,
  )

  // Bob syncing empty threads cannot wipe admin's thread, and cannot tamper with admin's message body or spoof authorName
  assert.equal(
    (await app.inject({
      method: 'PUT',
      url: `${docCommentsPath(childDoc.id)}/sync`,
      headers: { cookie: bobCookie },
      payload: {
        threads: [
          {
            id: adminThread.id,
            quoteText: 'hello',
            status: 'open',
            messages: [
              { id: adminThread.messages[0]!.id, authorName: 'Admin', body: 'TAMPERED BY BOB' },
              { id: 'bob-msg-1', authorName: 'Spoofed CEO', body: 'Bob reply' },
            ],
          },
        ],
      },
    })).statusCode,
    204,
  )
  const afterSync = (await app.inject({ method: 'GET', url: docCommentsPath(childDoc.id), headers: { cookie: adminCookie } }))
    .json<{ threads: Array<{ id: string; messages: Array<{ id: string; authorName: string; body: string }> }> }>()
  const t0 = afterSync.threads.find(x => x.id === adminThread.id)!
  assert.equal(t0.messages.find(m => m.id === adminThread.messages[0]!.id)?.body, 'Admin review note')
  assert.equal(t0.messages.find(m => m.id === 'bob-msg-1')?.authorName, 'Bob')

  // 6. Share link whitespace password rejected + HttpOnly share-unlock cookie works for export & Range attachments
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: docSharesPath(childDoc.id),
      headers: { cookie: adminCookie },
      payload: { role: 'viewer', accessScope: 'anyone', password: '        ' },
    })).statusCode,
    400,
  )

  // Genuine 1x1 transparent PNG
  const pngBytes = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=',
    'base64',
  )
  // Reject avatar + documentId bypass
  assert.equal(
    (await app.inject({
      method: 'POST',
      url: `${ATTACHMENTS_PATH}?kind=avatar&documentId=${childDoc.id}`,
      headers: { cookie: bobCookie, 'content-type': 'image/png' },
      payload: pngBytes,
    })).statusCode,
    400,
  )

  const uploaded = (await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${childDoc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'diagram.png' },
    payload: pngBytes,
  })).json<UploadedAttachment>()

  const shareCreated = (await app.inject({
    method: 'POST',
    url: docSharesPath(childDoc.id),
    headers: { cookie: adminCookie },
    payload: { role: 'viewer', accessScope: 'anyone', password: 'SecretLink99!', allowExport: true },
  })).json<CreatedShareLinkResponse>()

  const resolved = await app.inject({
    method: 'POST',
    url: `${SHARES_RESOLVE_PATH}/${shareCreated.token}/resolve`,
    payload: { password: 'SecretLink99!' },
  })
  assert.equal(resolved.statusCode, 200)
  const rawSetCookie = resolved.headers['set-cookie']
  const unlockCookie = (Array.isArray(rawSetCookie) ? rawSetCookie : [String(rawSetCookie ?? '')])
    .map(c => c.split(';')[0])
    .find(c => c.includes('folio_share_unlock='))
  assert.ok(unlockCookie, 'expected HttpOnly share unlock cookie')

  // Attachment supports Range (206) using unlock cookie WITHOUT ?sharePassword=
  const rangeRes = await app.inject({
    method: 'GET',
    url: `${uploaded.url}?shareToken=${shareCreated.token}`,
    headers: { cookie: unlockCookie, range: 'bytes=0-7' },
  })
  assert.equal(rangeRes.statusCode, 206)
  assert.equal(rangeRes.headers['content-range'], `bytes 0-7/${pngBytes.byteLength}`)
  assert.equal(rangeRes.rawPayload.byteLength, 8)

  // HTML export includes <meta http-equiv="Content-Security-Policy"> using unlock cookie
  const htmlExport = await app.inject({
    method: 'GET',
    url: `${docPath(childDoc.id)}/export?format=html&shareToken=${shareCreated.token}`,
    headers: { cookie: unlockCookie },
  })
  assert.equal(htmlExport.statusCode, 200)
  assert.match(htmlExport.body, /http-equiv="Content-Security-Policy"/)

  // 7. Editor save with stale yjsEpoch returns 409 conflict
  const apiSave = await app.inject({
    method: 'PUT',
    url: docContentPath(childDoc.id),
    headers: { cookie: adminCookie },
    payload: { markdown: 'api updated', source: 'api' },
  })
  assert.equal(apiSave.statusCode, 200)
  const staleEditorSave = await app.inject({
    method: 'PUT',
    url: docContentPath(childDoc.id),
    headers: { cookie: adminCookie },
    payload: { markdown: 'stale overwrite', source: 'editor', yjsEpoch: childDoc.yjsEpoch },
  })
  assert.equal(staleEditorSave.statusCode, 409)

  // 8. Trash view hides trashed doc from non-deleter (bob), and purge deletes attachment row
  assert.equal((await app.inject({ method: 'DELETE', url: docPath(childDoc.id), headers: { cookie: adminCookie } })).statusCode, 204)
  const bobTrash = (await app.inject({ method: 'GET', url: `${DOCS_PATH}?view=trash`, headers: { cookie: bobCookie } })).json<{ documents: DocumentSummary[] }>()
  assert.equal(bobTrash.documents.some(d => d.id === childDoc.id), false)

  assert.equal((await app.inject({ method: 'DELETE', url: `${docPath(childDoc.id)}?purge=1`, headers: { cookie: adminCookie } })).statusCode, 204)
  const attCheck = await db.query('SELECT id FROM attachments WHERE id = $1', [uploaded.id])
  assert.equal(attCheck.rows.length, 0)
})
