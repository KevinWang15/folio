import assert from 'node:assert/strict'
import test from 'node:test'
import WebSocket from 'ws'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '#shared/attachments.ts'
import { permission } from '#shared/capabilities.ts'
import {
  SHARES_RESOLVE_PATH,
  docCommentsPath,
  docContentPath,
  docPath,
  docPublishPath,
  docSharesPath,
  docVersionsPath,
  publicationPath,
  type CreatedShareLinkResponse,
  type DocumentDetail,
  type SharedPage,
} from '#shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '#shared/notifications.ts'
import { createNotificationRepository } from '../backend/notifications/repository.ts'
import { joinRoom, listen } from './collab.ts'
import { documentFixture, json, openShare } from './helpers.ts'

test('a link can give no more than its creator holds, and its password needs eight characters', async t => {
  const { reader, send, grant, role, root } = await documentFixture(t)
  await grant(await role('ReadAndShare', [permission('doc.read'), permission('doc.share')]), { kind: 'document', documentId: root })
  const link = (payload: object) => send(docSharesPath(root), { accessScope: 'anyone', ...payload }, reader.cookie)
  assert.equal((await link({ role: 'editor' })).statusCode, 403)
  for (const password of ['short', '        ']) assert.equal((await link({ role: 'viewer', password })).statusCode, 400)
  assert.ok(json<CreatedShareLinkResponse>(await link({ role: 'viewer', password: 'longenoughpw' }), 201).token)
})

test('a password-protected link opens only with its password', async t => {
  const { app, send, root } = await documentFixture(t)
  const { token } = json<CreatedShareLinkResponse>(await send(docSharesPath(root), {
    role: 'viewer', accessScope: 'anyone', password: 'secret-pass', allowExport: false, expiresInDays: 7,
  }), 201)
  const wrong = await app.inject({ method: 'POST', url: SHARES_RESOLVE_PATH, payload: { token, password: 'wrong' } })
  assert.equal(json<{ code: string }>(wrong, 401).code, 'sharePasswordInvalid')
  assert.equal((await openShare(app, token, { password: 'secret-pass' })).document.id, root)
})

test('a link to a page inside a tree shows that page alone', async t => {
  const { app, send, child } = await documentFixture(t)
  const { token } = json<CreatedShareLinkResponse>(await send(docSharesPath(child), { role: 'viewer', accessScope: 'anyone' }), 201)
  const session = await openShare(app, token)
  assert.equal(session.document.parentId, null)
  assert.deepEqual(session.pages.map(p => p.id), [child])
})

test('secret and public trees respect exclusions and independent file ownership through revocation', async t => {
  const { app, owner, read, send, remove, unbind, root, child, leaf, other } = await documentFixture(t)
  const attach = async (id: string) => json<UploadedAttachment>(await app.inject({
    method: 'POST', url: `${ATTACHMENTS_PATH}?documentId=${id}`,
    headers: { cookie: owner.cookie, 'content-type': 'text/plain', 'x-attachment-filename': 'sample.txt' },
    payload: 'File contents',
  }), 201).url
  const file = await attach(leaf)
  const unrelated = await attach(other)
  const link = async (scope: object) =>
    json<CreatedShareLinkResponse>(await send(docSharesPath(root), { role: 'viewer', accessScope: 'anyone', ...scope }), 201)
  const exact = await openShare(app, (await link({})).token)
  assert.equal((await read(file + '?shareRef=' + exact.ref, exact.cookie)).statusCode, 404)
  const branch = await link({ reach: 'subtree' })
  const { cookie, pages } = await openShare(app, branch.token, { pageId: leaf })
  assert.equal(pages.length, 3)
  const media = file + '?shareRef=' + branch.link.id
  assert.equal((await read(media)).statusCode, 404)
  assert.equal((await read(media, cookie)).statusCode, 200)
  assert.equal((await read(unrelated + '?shareRef=' + branch.link.id, cookie)).statusCode, 404)

  const publication = json<{ id: string }>(await send(docPublishPath(root), { reach: 'subtree', excludedIds: [leaf] }))
  const published = async () => json<{ pages: SharedPage[] }>(await read(publicationPath(root))).pages
  assert.equal((await published()).length, 2)
  assert.equal((await read(publicationPath(root) + '?pageId=' + leaf)).statusCode, 404)
  assert.equal((await read(docPath(child))).statusCode, 200)
  assert.equal((await read(docVersionsPath(child))).statusCode, 403)
  assert.equal((await read(docCommentsPath(child))).statusCode, 403)
  assert.equal((await remove(docPath(child))).statusCode, 204)
  assert.equal((await published()).length, 1)
  assert.equal((await read(docPath(child))).statusCode, 404)
  assert.equal((await read(docPath(leaf) + '?shareRef=' + branch.link.id, cookie)).statusCode, 404)
  assert.equal((await read(media, cookie)).statusCode, 404)
  json(await send(docPath(child) + '/restore', {}))
  assert.equal((await read(media, cookie)).statusCode, 404)
  json(await send(docPath(leaf) + '/restore', {}))
  assert.equal((await read(media, cookie)).statusCode, 200)
  assert.equal((await remove(docSharesPath(root) + '/' + branch.link.id)).statusCode, 204)
  assert.equal((await read(media, cookie)).statusCode, 404)
  assert.equal((await read(docPath(child))).statusCode, 200)
  await unbind(publication.id)
  assert.equal((await read(publicationPath(root))).statusCode, 404)
  assert.equal((await read(docPath(child))).statusCode, 404)
})

test('link sessions isolate simultaneous roles, require proof and expire independently', async t => {
  const { app, root, send, read, db, reader } = await documentFixture(t)
  const path = docPath(root)
  const make = async (role: string, password: string) => {
    const { token } = json<CreatedShareLinkResponse>(await send(docSharesPath(root), { role, password, accessScope: 'anyone' }), 201)
    const session = await openShare(app, token, { password })
    assert.equal(session.cookie.includes(token), false)
    return { ...session, token, query: '?shareRef=' + session.ref }
  }
  const view = await make('viewer', 'Read this page')
  const review = await make('reviewer', 'Read the history')
  const cookies = view.cookie + '; ' + review.cookie
  const history = docVersionsPath(root)
  assert.equal((await read(path + review.query, view.cookie)).statusCode, 404)
  assert.equal((await read(history + view.query, cookies)).statusCode, 403)
  assert.equal((await read(history + review.query, cookies)).statusCode, 200)
  assert.equal((await send(docCommentsPath(root) + review.query, { body: 'No' }, cookies)).statusCode, 403)
  const save = await app.inject({ method: 'PUT', url: docContentPath(root) + view.query, headers: { cookie: cookies }, payload: { markdown: 'Should fail' } })
  assert.equal(save.statusCode, 403)
  assert.equal((await send(SHARES_RESOLVE_PATH, { token: view.token }, cookies)).statusCode, 200)
  await db.query("UPDATE share_sessions SET expires_at = now() - interval '1 minute' WHERE link_id = $1", [review.ref])
  assert.equal((await read(path + review.query, cookies)).statusCode, 404)
  assert.equal((await read(path + view.query, cookies)).statusCode, 200)
  assert.equal((await send(SHARES_RESOLVE_PATH, { token: review.token }, cookies)).statusCode, 401)
  const editor = await make('editor', 'Editor access')
  const named = await send(history + editor.query, { label: 'Snapshot' }, reader.cookie + '; ' + editor.cookie)
  assert.equal(named.statusCode, 201, named.body)
  assert.equal((await read(path, reader.cookie)).statusCode, 404)
})

test('a publication cannot keep a former reviewer in a room or in mention notifications', { timeout: 20_000 }, async t => {
  const { harness, owner, reader, db, bind, unbind, root, leaf, read, send } = await documentFixture(t)
  const reviewer = await bind('subtree')
  const notifications = createNotificationRepository(db)
  const mention = () => notifications.notifyMentions({
    handles: ['robin'], actorId: owner.id, actorName: 'Olive', documentId: leaf, documentTitle: 'Mistletoe', snippet: 'Private discussion',
  })
  const mentions = async () => json<NotificationsResponse>(await read(NOTIFICATIONS_PATH, reader.cookie)).notifications.filter(n => n.kind === 'mention').length
  await mention()
  assert.equal(await mentions(), 1)

  const room = await listen(harness)
  const editing = await joinRoom(t, room(leaf), owner.cookie)
  const reviewing = await joinRoom(t, room(leaf), reader.cookie)
  const publication = json<{ id: string }>(await send(docPublishPath(root), { reach: 'subtree' }))
  await unbind(reviewer)
  assert.equal(await reviewing.closed, 4003)
  assert.equal(json<DocumentDetail>(await read(docPath(leaf), reader.cookie)).capabilities.canReview, false)
  await mention()
  assert.equal(await mentions(), 0)
  await unbind(publication.id)
  await editing.roundTrip()
  assert.equal(editing.ws.readyState, WebSocket.OPEN)
})
