import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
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
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { TOKENS_PATH, type CreatedTokenResponse } from '#shared/tokens.ts'
import { systemRoleId } from '../backend/access/roles.ts'
import { createTestHarness, eventually, json } from './helpers.ts'

/** Ada's page, shared with Bob and with Carol's group as DocCommenter once both share notifications arrived. */
async function sharedPage(t: TestContext) {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const ada = await harness.user('ada', { admin: true })
  const bob = await harness.user('bob')
  const carol = await harness.user('carol')
  const asAda = { cookie: ada.cookie }
  const space = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: asAda }))
  const page = json<DocumentDetail>(await app.inject({ method: 'POST', url: DOCS_PATH, headers: asAda, payload: { spaceId: space.id, title: 'Architecture Spec', markdown: '# Spec' } }), 201)
  const roleId = await systemRoleId(db, 'DocCommenter')
  const share = async (subject: object) => json(await app.inject({
    method: 'POST', url: BINDINGS_PATH, headers: asAda, payload: { subject, roleId, scope: { kind: 'document', documentId: page.id, reach: 'self' } },
  }), 201)
  await share({ type: 'user', id: bob.id })
  const group = json<GroupView>(await app.inject({ method: 'POST', url: GROUPS_PATH, headers: asAda, payload: { name: 'Reviewers', description: 'Spec reviewers' } }), 201)
  json(await app.inject({ method: 'PUT', url: `${GROUPS_PATH}/${group.id}/members/${carol.id}`, headers: asAda }))
  await share({ type: 'group', id: group.id })
  const inbox = async (cookie: string, query = '') => json<NotificationsResponse>(await app.inject({ url: NOTIFICATIONS_PATH + query, headers: { cookie } }))
  // Share notifications are sent after the binding is saved.
  for (const person of [bob, carol]) await eventually(async () => (await inbox(person.cookie)).unreadCount === 1, 'the share notification')
  return { harness, app, ada, bob, carol, page, inbox }
}

/** Bob comments on Ada's page and Carol replies, mentioning Ada. */
async function discussion(t: TestContext) {
  const fixture = await sharedPage(t)
  const { app, bob, carol, page } = fixture
  const thread = json<CommentThreadView>(await app.inject({
    method: 'POST', url: docCommentsPath(page.id), headers: { cookie: bob.cookie }, payload: { body: 'Should we include failover latency numbers?' },
  }), 201)
  json(await app.inject({
    method: 'POST', url: `${docCommentsPath(page.id)}/${thread.id}/replies`, headers: { cookie: carol.cookie }, payload: { body: 'Good point! @ada can you confirm the p99 budget?' },
  }), 201)
  return { ...fixture, thread }
}

test('sharing a page notifies the person and the members of the group, with a link to the page', async t => {
  const { app, bob, carol, page } = await sharedPage(t)
  const response = await app.inject({ url: NOTIFICATIONS_PATH, headers: { cookie: bob.cookie } })
  assert.equal(response.headers['cache-control'], 'no-store')
  const [notification] = json<NotificationsResponse>(response).notifications
  assert.equal(notification?.kind, 'share')
  assert.equal(notification?.roleName, 'DocCommenter')
  assert.equal(notification?.href, `/docs/${page.id}`)
  assert.equal(notification?.read, false)
  const forCarol = json<NotificationsResponse>(await app.inject({ url: NOTIFICATIONS_PATH, headers: { cookie: carol.cookie } }))
  assert.equal(forCarol.notifications[0]?.kind, 'share')
})

test('a comment notifies the page owner, a reply the thread\'s author, and a mention replaces the reply notification', async t => {
  const { ada, bob, page, thread, inbox } = await discussion(t)
  const link = `/docs/${page.id}?comment=${thread.id}`
  const forAda = await inbox(ada.cookie)
  assert.equal(forAda.unreadCount, 2)
  assert.deepEqual(forAda.notifications.map(n => [n.kind, n.threadId]), [['mention', thread.id], ['comment', thread.id]])
  assert.equal(forAda.notifications[1]?.href, link)
  const forBob = await inbox(bob.cookie)
  assert.equal(forBob.unreadCount, 2)
  assert.equal(forBob.notifications[0]?.kind, 'reply')
  assert.equal(forBob.notifications[0]?.href, link)
})

test('people mark their own notifications read or unread and delete them', async t => {
  const { app, ada, bob, inbox } = await discussion(t)
  const [mention, comment] = (await inbox(ada.cookie)).notifications
  const asAda = { cookie: ada.cookie }
  const asBob = { cookie: bob.cookie }
  assert.equal((await app.inject({ method: 'PUT', url: notificationReadPath(mention!.id), headers: asBob })).statusCode, 404)
  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(mention!.id), headers: asBob })).statusCode, 404)

  assert.equal((await app.inject({ method: 'PUT', url: notificationReadPath(mention!.id), headers: asAda })).statusCode, 204)
  const unread = await inbox(ada.cookie, '?unread=1&limit=1')
  assert.equal(unread.unreadCount, 1)
  assert.deepEqual(unread.notifications.map(n => n.id), [comment!.id])
  assert.equal((await app.inject({ method: 'DELETE', url: notificationReadPath(mention!.id), headers: asAda })).statusCode, 204)
  assert.equal((await inbox(ada.cookie)).unreadCount, 2)
  assert.equal((await app.inject({ method: 'POST', url: NOTIFICATIONS_READ_ALL_PATH, headers: asAda })).statusCode, 204)
  assert.equal((await inbox(ada.cookie)).unreadCount, 0)

  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(mention!.id), headers: asAda })).statusCode, 204)
  assert.equal((await app.inject({ method: 'DELETE', url: notificationPath(mention!.id), headers: asAda })).statusCode, 404)
  assert.equal((await app.inject({ method: 'POST', url: NOTIFICATIONS_DELETE_PATH, headers: asAda, payload: { ids: [comment!.id] } })).statusCode, 204)
  assert.deepEqual((await inbox(ada.cookie)).notifications, [])
})

test('a token with notifications:read can read notifications but not change them', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const bob = await harness.user('bob')
  const { secret } = json<CreatedTokenResponse>(await app.inject({
    method: 'POST', url: TOKENS_PATH, headers: { cookie: bob.cookie }, payload: { name: 'Notif Reader', permissions: { notifications: 'read' } },
  }), 201)
  const headers = { authorization: `Bearer ${secret}` }
  assert.equal((await app.inject({ url: NOTIFICATIONS_PATH, headers })).statusCode, 200)
  assert.equal((await app.inject({ method: 'POST', url: NOTIFICATIONS_READ_ALL_PATH, headers })).statusCode, 403)
})
