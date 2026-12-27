import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { once } from 'node:events'
import WebSocket from 'ws'
import { createNotificationRepository } from '../backend/notifications/repository.ts'
import { hashPassword } from '../backend/auth/password.ts'
import { systemRoleId } from '../backend/access/roles.ts'
import { BINDINGS_PATH } from '../shared/access.ts'
import { PASSWORD_SESSION_PATH } from '../shared/session.ts'
import { createTestHarness, extractSessionCookie, openShare } from './helpers.ts'

async function fixture(t: TestContext) {
  const inbox: string[] = []
  const h = await createTestHarness({ signupMailer: async mail => { inbox.push(mail.text) } })
  t.after(() => h.close())
  const { db, folio: { app, accounts } } = h
  const password = 'Document test only!'
  const signup = { passwordHash: await hashPassword(password) }
  async function user(username: string) {
    const email = username + '@example.org'
    const { id } = await accounts.createAccount(db, { username, email, name: username, signup })
    const login = await app.inject({ method: 'POST', url: PASSWORD_SESSION_PATH, payload: { username, password } })
    return { id, email, cookie: extractSessionCookie(login.headers) }
  }
  const owner = await user('olive')
  const reader = await user('robin')
  const read = (url: string, cookie = '') => app.inject({ url, headers: { cookie } })
  const send = (url: string, payload: object, cookie = owner.cookie) =>
    app.inject({ method: 'POST', url, payload, headers: { cookie } })
  const remove = (url: string) => app.inject({ method: 'DELETE', url, headers: { cookie: owner.cookie } })
  const spaceId = (await read('/api/spaces', owner.cookie)).json().spaces[0].id
  const page = async (title: string, parentId?: string) => {
    const res = await send('/api/docs', { title, parentId, spaceId, markdown: title })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<{ id: string }>().id
  }
  const root = await page('Fieldwork')
  const child = await page('Hedgerow', root)
  const leaf = await page('Mistletoe', child)
  const other = await page('Spare')
  const doc = (id: string) => '/api/docs/' + id
  const bind = async (reach: string, excludedIds: string[] = []) => {
    const res = await send(BINDINGS_PATH, {
      subject: { type: 'user', id: reader.id }, roleId: await systemRoleId(db, 'DocReviewer'),
      scope: { kind: 'document', documentId: root, reach, excludedIds },
    })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<{ id: string }>().id
  }
  return { owner, reader, db, app, spaceId, collab: h.folio.collab, inbox, read, send, remove, page, doc, bind, root, child, leaf, other }
}

test('document reach is consistent for direct reads, Shared with Me, search, exclusions and moves', async t => {
  const { reader, read, send, remove, page, doc, bind, root, child, leaf, other } = await fixture(t)
  const status = (id: string) => read(doc(id), reader.cookie).then(r => r.statusCode)
  for (const [reach, expected] of [
    ['self', [200, 404, 404]], ['children', [404, 200, 404]],
    ['descendants', [404, 200, 200]], ['subtree', [200, 200, 200]],
  ] as const) {
    const id = await bind(reach)
    assert.deepEqual(await Promise.all([root, child, leaf].map(status)), expected)
    const shared = (await read('/api/docs?view=shared', reader.cookie)).json().documents
    assert.equal(shared.length, expected.filter(n => n === 200).length)
    const hits = (await read('/api/search?q=Mistletoe', reader.cookie)).json().hits
    assert.equal(hits.length > 0, expected[2] === 200)
    assert.equal((await remove(BINDINGS_PATH + '/' + id)).statusCode, 204)
  }
  await bind('subtree', [child])
  assert.equal(await status(leaf), 404)
  const sub = await page('Fresh', root)
  assert.equal(await status(sub), 200)
  const move = (id: string, targetParentId: string | null, confirmAccessChange = false) =>
    send(doc(id) + '/move', { targetParentId, confirmAccessChange })
  assert.equal((await move(other, root)).statusCode, 409)
  assert.equal(await status(other), 404)
  assert.equal((await move(other, root, true)).statusCode, 200)
  assert.equal(await status(other), 200)
  assert.equal((await move(other, null)).statusCode, 200)
  assert.equal(await status(other), 404)
})

test('secret and public trees respect exclusions and independent file ownership through revocation', async t => {
  const { app, owner, read, send, remove, doc, root, child, leaf, other } = await fixture(t)
  const attach = async (id: string) => (await app.inject({
    method: 'POST', url: '/api/attachments?documentId=' + id,
    headers: { cookie: owner.cookie, 'content-type': 'text/plain', 'x-attachment-filename': 'sample.txt' },
    payload: 'File contents',
  })).json<{ url: string }>().url
  const file = await attach(leaf)
  const unrelated = await attach(other)
  const link = async (scope: object) => (await send(doc(root) + '/shares', {
    role: 'viewer', accessScope: 'anyone', ...scope,
  })).json()
  const exact = await link({})
  const exactSession = await openShare(app, exact.token)
  assert.equal((await read(file + '?shareRef=' + exactSession.ref, exactSession.cookie)).statusCode, 404)
  for (const query of ['', '?kind=file', '?kind=avatar', '?documentId=' + leaf + '&kind=avatar']) {
    const invalid = await app.inject({
      method: 'POST', url: '/api/attachments' + query,
      headers: { cookie: owner.cookie, 'content-type': 'text/plain' }, payload: 'Orphan',
    })
    assert.equal(invalid.statusCode, 400, invalid.body)
  }
  const branch = await link({ reach: 'subtree' })
  const resolve = await send('/api/shares/resolve', { token: branch.token, pageId: leaf }, '')
  assert.equal(resolve.statusCode, 200, resolve.body)
  assert.equal(resolve.json().pages.length, 3)
  const media = file + '?shareRef=' + branch.link.id
  const cookie = String(resolve.headers['set-cookie']).split(';')[0]!
  assert.equal((await read(media)).statusCode, 404)
  assert.equal((await read(media, cookie)).statusCode, 200)
  assert.equal((await read(unrelated + '?shareRef=' + branch.link.id, cookie)).statusCode, 404)
  const publication = await send(doc(root) + '/publish', { reach: 'subtree', excludedIds: [leaf] })
  assert.equal(publication.statusCode, 200, publication.body)
  const published = '/api/publications/' + root
  assert.equal((await read(published)).json().pages.length, 2)
  assert.equal((await read(published + '?pageId=' + leaf)).statusCode, 404)
  assert.equal((await read(doc(child))).statusCode, 200)
  assert.equal((await read(doc(child) + '/versions')).statusCode, 403)
  assert.equal((await read(doc(child) + '/comments')).statusCode, 403)
  assert.equal((await remove(doc(root) + '/shares/' + branch.link.id)).statusCode, 204)
  assert.equal((await read(media, cookie)).statusCode, 404)
  assert.equal((await read(doc(child))).statusCode, 200)
  assert.equal((await remove(BINDINGS_PATH + '/' + publication.json().id)).statusCode, 204)
  assert.equal((await read(published)).statusCode, 404)
  assert.equal((await read(doc(child))).statusCode, 404)
})

test('email invites bind only after intended recipient accepts and recheck the sender’s authority', async t => {
  const { owner, reader, db, inbox, read, send, remove, doc, root, child, leaf } = await fixture(t)
  const invite = async (id: string) => {
    const res = await send(doc(id) + '/invitations', { role: 'commenter', email: reader.email, reach: 'subtree' })
    assert.equal(res.statusCode, 201, res.body)
    return '/api/invitations/' + res.json().id
  }
  const first = await invite(root)
  assert.match(inbox[0]!, /invitations#/)
  assert.equal((await read(doc(root), reader.cookie)).statusCode, 404)
  assert.equal((await send(first + '/accept', {}, owner.cookie)).statusCode, 404)
  assert.equal((await remove(first)).statusCode, 204)
  assert.equal((await send(first + '/accept', {}, reader.cookie)).statusCode, 404)
  const current = await invite(child)
  const accept = () => send(current + '/accept', {}, reader.cookie)
  assert.equal((await accept()).statusCode, 200)
  assert.equal((await accept()).statusCode, 404)
  assert.equal((await read(doc(leaf), reader.cookie)).json().capabilities.canComment, true)
  assert.equal((await read(doc(root), reader.cookie)).statusCode, 404)
  const stale = await invite(root)
  await db.query("DELETE FROM bindings WHERE user_id = $1 AND space_id IS NOT NULL", [owner.id])
  assert.equal((await send(stale + '/accept', {}, reader.cookie)).statusCode, 403)
  assert.equal((await read(doc(root), reader.cookie)).statusCode, 404)
})

test('publication cannot keep a former reviewer in a room or expose comment notifications', { timeout: 20_000 }, async t => {
  const { app, collab, owner, reader, db, bind, doc, root, leaf, read, send, remove } = await fixture(t)
  const grantId = await bind('subtree')
  const notification = createNotificationRepository(db)
  const mention = () => notification.notifyMentions({
    handles: ['robin'], actorId: owner.id, actorName: 'Olive', documentId: leaf,
    documentTitle: 'Mistletoe', snippet: 'Private discussion',
  })
  const inbox = async () => (await read('/api/notifications', reader.cookie)).json().unreadCount
  await mention()
  assert.equal(await inbox(), 1)

  collab.attach(app.server)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const url = address.replace(/^http/, 'ws') + '/ws/docs/' + leaf
  const connect = async (cookie: string) => {
    const ws = new WebSocket(url, { headers: { cookie, origin: 'http://127.0.0.1:3000' } })
    t.after(() => { ws.terminate() })
    await once(ws, 'open')
    return ws
  }
  const editor = await connect(owner.cookie)
  const reviewer = await connect(reader.cookie)
  const publication = await send(doc(root) + '/publish', { reach: 'subtree' })
  assert.equal(publication.statusCode, 200)
  const closed = once(reviewer, 'close')
  assert.equal((await remove(BINDINGS_PATH + '/' + grantId)).statusCode, 204)
  assert.equal((await closed)[0], 4003)
  assert.equal((await read(doc(leaf), reader.cookie)).json().capabilities.canReview, false)
  await mention()
  assert.equal(await inbox(), 0)
  assert.equal((await remove(BINDINGS_PATH + '/' + publication.json().id)).statusCode, 204)
  assert.equal(editor.readyState, WebSocket.OPEN)
  editor.close()
})

test('delegation checks the branch, preserves independent grants and isolates scope exclusions', async t => {
  const { send, read, bind, reader, doc, root, child, leaf, other, remove } = await fixture(t)
  const direct = await bind('self')
  const branch = await bind('subtree', [leaf])
  assert.equal((await send(doc(root) + '/publish', {}, reader.cookie)).statusCode, 403)
  assert.equal((await send(doc(root) + '/publish', { reach: 'subtree', excludedIds: [other] })).statusCode, 400)
  assert.equal((await read(doc(child), reader.cookie)).statusCode, 200)
  assert.equal((await read(doc(leaf), reader.cookie)).statusCode, 404)
  assert.equal((await remove(BINDINGS_PATH + '/' + branch)).statusCode, 204)
  assert.equal((await read(doc(root), reader.cookie)).statusCode, 200)
  assert.equal((await read(doc(child), reader.cookie)).statusCode, 404)
  assert.equal((await remove(BINDINGS_PATH + '/' + direct)).statusCode, 204)
  const link = await send(doc(child) + '/shares', { role: 'viewer', accessScope: 'anyone' })
  assert.equal(link.statusCode, 201)
  const result = await send('/api/shares/resolve', { token: link.json().token }, '')
  assert.equal(result.json().document.parentId, null)
  assert.deepEqual(result.json().pages.map((p: { id: string }) => p.id), [child])
  assert.equal((await read(doc(child) + '/versions?shareRef=' + result.json().grant.id, String(result.headers['set-cookie']).split(';')[0])).statusCode, 403)
})

test('link sessions isolate simultaneous roles, require proof and expire independently', async t => {
  const { app, root, doc, send, read, db, reader } = await fixture(t)
  const path = doc(root)
  const make = async (role: string, password: string) => {
    const res = await send(path + '/shares', { role, password, accessScope: 'anyone' })
    assert.equal(res.statusCode, 201, res.body)
    const { token } = res.json()
    const session = await openShare(app, token, password)
    assert.ok(!session.cookie.includes(token))
    return { ...session, token, query: '?shareRef=' + session.ref }
  }
  const view = await make('viewer', 'Read this page')
  const review = await make('reviewer', 'Read the history')
  const cookies = view.cookie + '; ' + review.cookie
  const history = path + '/versions'
  assert.equal((await read(path + '?shareToken=' + review.token)).statusCode, 404)
  assert.equal((await app.inject({ url: path, headers: { 'x-share-token': review.token } })).statusCode, 404)
  assert.equal((await read(path + review.query, view.cookie)).statusCode, 404)
  assert.equal((await read(history + view.query, cookies)).statusCode, 403)
  assert.equal((await read(history + review.query, cookies)).statusCode, 200)
  assert.equal((await send(path + '/comments' + review.query, { body: 'No' }, cookies)).statusCode, 403)
  assert.equal((await send('/api/shares/resolve', { token: view.token }, cookies)).statusCode, 200)
  await db.query("UPDATE share_sessions SET expires_at = now() - interval '1 minute' WHERE link_id = $1", [review.ref])
  assert.equal((await read(path + review.query, cookies)).statusCode, 404)
  assert.equal((await read(path + view.query, cookies)).statusCode, 200)
  assert.equal((await send('/api/shares/resolve', { token: review.token }, cookies)).statusCode, 401)
  const editor = await make('editor', 'Editor access')
  const named = await send(history + editor.query, { label: 'Snapshot' }, reader.cookie + '; ' + editor.cookie)
  assert.equal(named.statusCode, 201, named.body)
  assert.equal((await read(path, reader.cookie)).statusCode, 404)
})

test('space counts and review actions respect independent permissions', async t => {
  const { reader, spaceId, db, read, root, owner, doc, send, bind } = await fixture(t)
  const grant = await send(BINDINGS_PATH, {
    subject: { type: 'user', id: reader.id }, roleId: await systemRoleId(db, 'SpaceViewer'),
    scope: { kind: 'space', spaceId },
  })
  assert.equal(grant.statusCode, 201, grant.body)
  const count = async () => (await read('/api/spaces/' + spaceId, reader.cookie)).json().docCount
  assert.equal(await count(), 0)
  await bind('self')
  assert.equal(await count(), 1)
  await db.query('DELETE FROM bindings WHERE user_id = $1 AND document_id = $2', [reader.id, root])
  const role = await db.query<{ id: string }>(
    `INSERT INTO roles (name, permissions) VALUES ('Comment only', $1) RETURNING id`,
    [JSON.stringify(['doc.read', 'doc.comment'].map(capability => ({ capability, conditions: [] })))],
  )
  const assigned = await send(BINDINGS_PATH, {
    subject: { type: 'user', id: reader.id }, roleId: role.rows[0].id,
    scope: { kind: 'document', documentId: root },
  }, owner.cookie)
  assert.equal(assigned.statusCode, 201, assigned.body)
  assert.equal((await read(doc(root) + '/comments', reader.cookie)).statusCode, 403)
  assert.equal((await send(doc(root) + '/comments', { body: 'No' }, reader.cookie)).statusCode, 403)
})
