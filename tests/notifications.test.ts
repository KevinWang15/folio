import assert from 'node:assert/strict'
import test from 'node:test'
import { BINDINGS_PATH, GROUPS_PATH, type GroupView } from '#shared/access.ts'
import { DOCS_PATH, docCommentsPath, type CommentThreadView, type DocumentDetail } from '#shared/documents.ts'
import {
  NOTIFICATIONS_DELETE_PATH,
  NOTIFICATIONS_PATH,
  NOTIFICATIONS_READ_ALL_PATH,
  notificationPath,
  notificationReadPath,
  type NotificationsResponse,
} from '#shared/notifications.ts'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { ADMINISTRATOR, bindSystemRole, systemRoleId } from '../backend/access/roles.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { createTestHarness, extractSessionCookie } from './helpers.ts'

test('notifications end-to-end: share, comment, reply, mention deduplication, deep links, unread/delete APIs, and RBAC/PAT enforcement', async t => {
  const harness = await createTestHarness({ site: 'http://127.0.0.1:3000' })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const ada = await accounts.setPassword({ username: 'ada', password: 'Password123!', name: 'Ada Owner' })
  const bob = await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Reviewer' })
  const carol = await accounts.setPassword({ username: 'carol', password: 'Password123!', name: 'Carol Teammate' })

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
    return extractSessionCookie(res.headers)
  }

  const adaCookie = await login('ada')
  const bobCookie = await login('bob')
  const carolCookie = await login('carol')

  const personalSpace = (await app.inject({
    method: 'GET',
    url: `${SPACES_PATH}/personal`,
    headers: { cookie: adaCookie },
  })).json<SpaceSummary>()

  const doc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adaCookie },
    payload: { spaceId: personalSpace.id, title: 'Architecture Spec', markdown: '# Spec' },
  })).json<DocumentDetail>()

  // 1. Direct document share to Bob notifies Bob with kind='share' and deep-link href
  const commenterRoleId = await systemRoleId(db, 'DocCommenter')
  const bindBob = await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: adaCookie },
    payload: {
      subject: { type: 'user', id: bob.id },
      roleId: commenterRoleId,
      scope: { kind: 'document', documentId: doc.id, reach: 'self' },
    },
  })
  assert.equal(bindBob.statusCode, 201)

  // Group share notifies group members (Carol) excluding actor (Ada)
  const teamGroup = (await app.inject({
    method: 'POST',
    url: GROUPS_PATH,
    headers: { cookie: adaCookie },
    payload: { name: 'Reviewers', description: 'Spec reviewers' },
  })).json<GroupView>()
  assert.equal((await app.inject({
    method: 'PUT',
    url: `${GROUPS_PATH}/${teamGroup.id}/members/${carol.id}`,
    headers: { cookie: adaCookie },
  })).statusCode, 200)
  assert.equal((await app.inject({
    method: 'POST',
    url: BINDINGS_PATH,
    headers: { cookie: adaCookie },
    payload: {
      subject: { type: 'group', id: teamGroup.id },
      roleId: commenterRoleId,
      scope: { kind: 'document', documentId: doc.id, reach: 'self' },
    },
  })).statusCode, 201)

  // Wait briefly for fire-and-forget onDocumentShared hook
  await new Promise(r => setTimeout(r, 80))

  const bobShareInbox = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: bobCookie },
  }))
  assert.equal(bobShareInbox.statusCode, 200)
  assert.equal(bobShareInbox.headers['cache-control'], 'no-store')
  const bobShares = bobShareInbox.json<NotificationsResponse>()
  assert.equal(bobShares.unreadCount, 1)
  assert.equal(bobShares.notifications[0]?.kind, 'share')
  assert.equal(bobShares.notifications[0]?.roleName, 'DocCommenter')
  assert.equal(bobShares.notifications[0]?.href, `/docs/${doc.id}`)
  assert.equal(bobShares.notifications[0]?.read, false)

  const carolShares = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: carolCookie },
  })).json<NotificationsResponse>()
  assert.equal(carolShares.unreadCount, 1)
  assert.equal(carolShares.notifications[0]?.kind, 'share')

  // 2. Bob comments on Ada's doc -> Ada gets kind='comment' with `?comment=<threadId>` deep link
  const commentRes = await app.inject({
    method: 'POST',
    url: docCommentsPath(doc.id),
    headers: { cookie: bobCookie },
    payload: { body: 'Should we include failover latency numbers?' },
  })
  assert.equal(commentRes.statusCode, 201)
  const thread = commentRes.json<CommentThreadView>()

  const adaInbox1 = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: adaCookie },
  })).json<NotificationsResponse>()
  assert.equal(adaInbox1.unreadCount, 1)
  assert.equal(adaInbox1.notifications[0]?.kind, 'comment')
  assert.equal(adaInbox1.notifications[0]?.threadId, thread.id)
  assert.equal(adaInbox1.notifications[0]?.href, `/docs/${doc.id}?comment=${thread.id}`)

  // 3. Carol replies and @mentions Ada -> Ada gets ONE 'mention' (deduplicated, not mention + reply),
  //    Bob (thread creator) gets ONE 'reply'!
  const replyRes = await app.inject({
    method: 'POST',
    url: `${docCommentsPath(doc.id)}/${thread.id}/replies`,
    headers: { cookie: carolCookie },
    payload: { body: 'Good point! @ada can you confirm the p99 budget?' },
  })
  assert.equal(replyRes.statusCode, 201)

  const adaInbox2 = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: adaCookie },
  })).json<NotificationsResponse>()
  assert.equal(adaInbox2.unreadCount, 2)
  assert.equal(adaInbox2.notifications[0]?.kind, 'mention')
  assert.equal(adaInbox2.notifications[0]?.threadId, thread.id)
  assert.equal(adaInbox2.notifications[1]?.kind, 'comment')

  const bobInbox2 = (await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { cookie: bobCookie },
  })).json<NotificationsResponse>()
  assert.equal(bobInbox2.unreadCount, 2)
  assert.equal(bobInbox2.notifications[0]?.kind, 'reply')
  assert.equal(bobInbox2.notifications[0]?.href, `/docs/${doc.id}?comment=${thread.id}`)

  // 4. Inbox filtering (?unread=1&limit=1), mark read (PUT), mark unread (DELETE /:id/read), mark all read, single & batch delete
  const n1 = adaInbox2.notifications[0]!
  const n2 = adaInbox2.notifications[1]!

  // Cross-user isolation: Bob cannot mark or delete Ada's notification
  assert.equal((await app.inject({ method: 'PUT', url: notificationReadPath(n1.id), headers: { cookie: bobCookie } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(n1.id), headers: { cookie: bobCookie } })).statusCode, 404)

  // Mark n1 read via PUT
  assert.equal((await app.inject({ method: 'PUT', url: notificationReadPath(n1.id), headers: { cookie: adaCookie } })).statusCode, 204)
  const unreadFiltered = (await app.inject({
    method: 'GET',
    url: `${NOTIFICATIONS_PATH}?unread=1&limit=1`,
    headers: { cookie: adaCookie },
  })).json<NotificationsResponse>()
  assert.equal(unreadFiltered.unreadCount, 1)
  assert.equal(unreadFiltered.notifications.length, 1)
  assert.equal(unreadFiltered.notifications[0]?.id, n2.id)

  // Mark n1 unread again via DELETE /:id/read
  assert.equal((await app.inject({ method: 'DELETE', url: notificationReadPath(n1.id), headers: { cookie: adaCookie } })).statusCode, 204)
  const afterUnread = (await app.inject({ method: 'GET', url: NOTIFICATIONS_PATH, headers: { cookie: adaCookie } })).json<NotificationsResponse>()
  assert.equal(afterUnread.unreadCount, 2)

  // Mark all read
  assert.equal((await app.inject({ method: 'POST', url: NOTIFICATIONS_READ_ALL_PATH, headers: { cookie: adaCookie } })).statusCode, 204)
  assert.equal((await app.inject({ method: 'GET', url: NOTIFICATIONS_PATH, headers: { cookie: adaCookie } })).json<NotificationsResponse>().unreadCount, 0)

  // Delete one via DELETE /:id
  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(n1.id), headers: { cookie: adaCookie } })).statusCode, 204)
  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(n1.id), headers: { cookie: adaCookie } })).statusCode, 404)

  // Batch delete remaining via POST /delete
  assert.equal((await app.inject({
    method: 'POST',
    url: NOTIFICATIONS_DELETE_PATH,
    headers: { cookie: adaCookie },
    payload: { ids: [n2.id] },
  })).statusCode, 204)
  assert.equal((await app.inject({ method: 'GET', url: NOTIFICATIONS_PATH, headers: { cookie: adaCookie } })).json<NotificationsResponse>().notifications.length, 0)

  // 5. PAT scope enforcement: read-only notifications PAT can GET, cannot PUT/DELETE
  const readOnlyPat = (await app.inject({
    method: 'POST',
    url: TOKENS_PATH,
    headers: { cookie: bobCookie },
    payload: { name: 'Notif Reader', permissions: { notifications: 'read' } },
  })).json<CreatedTokenResponse>()
  assert.equal((await app.inject({
    method: 'GET',
    url: NOTIFICATIONS_PATH,
    headers: { authorization: `Bearer ${readOnlyPat.secret}` },
  })).statusCode, 200)
  assert.equal((await app.inject({
    method: 'POST',
    url: NOTIFICATIONS_READ_ALL_PATH,
    headers: { authorization: `Bearer ${readOnlyPat.secret}` },
  })).statusCode, 403)
})
