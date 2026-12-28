import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import { once } from 'node:events'
import WebSocket from 'ws'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { loadRoomDocument, roomMarkdown } from '../backend/collab/markdown.ts'
import type { RoomEvent } from '../shared/collab.ts'
import { createNotificationRepository } from '../backend/notifications/repository.ts'
import { hashPassword } from '../backend/auth/password.ts'
import { systemRoleId } from '../backend/access/roles.ts'
import type { SystemRole, DocumentReach } from '../shared/capabilities.ts'
import type { DocumentSummary, DocumentTreeNode } from '../shared/documents.ts'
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
  const remove = (url: string, cookie = owner.cookie) => app.inject({ method: 'DELETE', url, headers: { cookie } })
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
  const bind = async (reach: DocumentReach, excludedIds: string[] = [], role: SystemRole = 'DocReviewer') => {
    const res = await send(BINDINGS_PATH, {
      subject: { type: 'user', id: reader.id }, roleId: await systemRoleId(db, role),
      scope: { kind: 'document', documentId: root, reach, excludedIds },
    })
    assert.equal(res.statusCode, 201, res.body)
    return res.json<{ id: string }>().id
  }
  const bindSpace = async (role: SystemRole) => {
    const res = await send(BINDINGS_PATH, {
      subject: { type: 'user', id: reader.id }, roleId: await systemRoleId(db, role), scope: { kind: 'space', spaceId },
    })
    assert.equal(res.statusCode, 201, res.body)
  }
  const home = async (view: string) => {
    const res = await read('/api/docs?view=' + view, reader.cookie)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<{ documents: DocumentSummary[] }>().documents
  }
  const tree = async () => (await read('/api/spaces/' + spaceId + '/tree', reader.cookie)).json<{ tree: DocumentTreeNode[] }>().tree
  return { owner, reader, db, app, spaceId, home, tree, bindSpace, collab: h.folio.collab, inbox, read, send, remove, page, doc, bind, root, child, leaf, other }
}

test('document reach is consistent for direct reads, Shared with Me, search, exclusions and moves', async t => {
  const { reader, read, send, remove, page, doc, bind, root, child, leaf, other, home } = await fixture(t)
  const status = (id: string) => read(doc(id), reader.cookie).then(r => r.statusCode)
  for (const [reach, expected] of [
    ['self', [200, 404, 404]], ['children', [404, 200, 404]],
    ['descendants', [404, 200, 200]], ['subtree', [200, 200, 200]],
  ] as const) {
    const id = await bind(reach)
    assert.deepEqual(await Promise.all([root, child, leaf].map(status)), expected)
    const shared = await home('shared')
    assert.equal(shared.length, expected.filter(n => n === 200).length)
    if (expected[1] === 200) assert.equal(shared.find(p => p.id === child)?.parentId, expected[0] === 200 ? root : null)
    if (expected[2] === 200) assert.equal(shared.find(p => p.id === leaf)?.parentId, child)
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
  const warning = await move(other, root)
  assert.equal(warning.statusCode, 409)
  assert.equal(warning.json().code, 'moveConfirmationRequired')
  assert.equal(await status(other), 404)
  assert.equal((await move(other, root, true)).statusCode, 200)
  assert.equal(await status(other), 200)
  assert.equal((await move(other, null)).statusCode, 200)
  assert.equal(await status(other), 404)
})

test('creation needs read access to the new page and rolls back inaccessible pages, versions and duplicates', async t => {
  const { reader, db, send, read, doc, bind, root, child, spaceId, bindSpace, tree, remove } = await fixture(t)
  await bindSpace('SpaceEditor')
  const space = async () => (await read('/api/spaces/' + spaceId, reader.cookie)).json()
  const create = (parentId?: string) => send('/api/docs', { spaceId, parentId, title: 'New page' }, reader.cookie)
  assert.equal((await space()).canCreateDoc, false)
  assert.equal((await space()).canReceiveDoc, true)
  for (let i = 0; i < 2; i++) assert.equal((await create()).statusCode, 403)
  const exact = await bind('self')
  assert.equal((await tree())[0].capabilities.canCreateChild, false)
  assert.equal((await create(root)).statusCode, 403)
  assert.equal((await send(doc(root) + '/duplicate', {}, reader.cookie)).statusCode, 403)
  assert.equal((await db.query('SELECT id FROM documents WHERE owner_id = $1', [reader.id])).rowCount, 0)
  assert.equal((await db.query('SELECT id FROM document_versions WHERE created_by = $1', [reader.id])).rowCount, 0)

  await remove(BINDINGS_PATH + '/' + exact)
  await bind('subtree', [child])
  assert.equal((await space()).canCreateDoc, false)
  const [branch] = await tree()
  assert.equal(branch.capabilities.canCreateChild, true)
  assert.equal(branch.capabilities.canDuplicate, false)
  assert.equal((await create(child)).statusCode, 404)
  const created = await create(root)
  assert.equal(created.statusCode, 201, created.body)
  assert.equal(created.json().parentId, root)
  assert.equal(created.json().capabilities.canWrite, false)
  assert.equal((await read(doc(created.json().id), reader.cookie)).statusCode, 200)
  assert.equal((await tree())[0].children[0].capabilities.canDuplicate, true)

  const role = await db.query<{ id: string }>(
    `INSERT INTO roles (name, permissions) VALUES ('Read own pages', $1) RETURNING id`,
    [JSON.stringify([{ capability: 'doc.read', conditions: [{ type: 'ownerIsPrincipal' }] }])],
  )
  const granted = await send(BINDINGS_PATH, {
    subject: { type: 'user', id: reader.id }, roleId: role.rows[0].id, scope: { kind: 'space', spaceId },
  })
  assert.equal(granted.statusCode, 201, granted.body)
  assert.equal((await space()).canCreateDoc, true)
  assert.equal((await create()).statusCode, 201)
  assert.equal((await read(doc(child), reader.cookie)).statusCode, 404)
})

test('Trash respects manager reach and exclusions, preserves parent edges, and rechecks revocation', async t => {
  const { reader, bind, send, read, remove, doc, root, child, leaf, other, home, page } = await fixture(t)
  const excluded = await page('Excluded', root)
  const grant = await bind('subtree', [excluded], 'DocManager')
  const restore = (id: string) => send(doc(id) + '/restore', {}, reader.cookie)
  const trash = async () => new Set((await home('trash')).map(p => p.id))
  assert.equal((await remove(doc(excluded))).statusCode, 204)
  assert.equal((await remove(doc(other))).statusCode, 204)
  assert.equal((await remove(doc(child), reader.cookie)).statusCode, 204)
  assert.deepEqual(await trash(), new Set([child, leaf]))
  assert.equal((await read(doc(child), reader.cookie)).statusCode, 404)
  assert.equal((await restore(excluded)).statusCode, 403)
  assert.equal((await restore(leaf)).statusCode, 409)
  assert.equal((await restore(child)).json().parentId, root)
  assert.equal((await restore(leaf)).json().parentId, child)
  assert.equal((await remove(doc(root), reader.cookie)).statusCode, 204)
  assert.deepEqual(await trash(), new Set([root, child, leaf]))
  assert.equal((await restore(root)).statusCode, 200)
  assert.equal((await remove(doc(leaf) + '?purge=1', reader.cookie)).statusCode, 204)
  assert.equal((await remove(BINDINGS_PATH + '/' + grant)).statusCode, 204)
  assert.equal((await trash()).size, 0)
  assert.equal((await restore(child)).statusCode, 403)
  assert.equal((await remove(doc(child) + '?purge=1', reader.cookie)).statusCode, 403)
  // An exclusion can only be selected while its root is visible.
  assert.equal((await send(doc(excluded) + '/restore', {})).statusCode, 200)
  await bind('children', [excluded], 'DocManager')
  assert.equal((await remove(doc(excluded))).statusCode, 204)
  assert.deepEqual(await trash(), new Set([child]))
  assert.equal((await restore(child)).statusCode, 200)
})

test('direct managers can restore a page and an unreadable restore stays in Trash', async t => {
  const { reader, db, read, remove, send, doc, root, bind } = await fixture(t)
  const grant = await bind('self', [], 'DocManager')
  const restore = () => send(doc(root) + '/restore', {}, reader.cookie)
  assert.equal((await remove(doc(root))).statusCode, 204)
  assert.equal((await restore()).statusCode, 200)
  const role = await db.query<{ id: string }>(
    `INSERT INTO roles (name, permissions) VALUES ('Delete only', $1) RETURNING id`,
    [JSON.stringify([{ capability: 'doc.delete', conditions: [] }])],
  )
  const assigned = await send(BINDINGS_PATH, {
    subject: { type: 'user', id: reader.id }, roleId: role.rows[0].id, scope: { kind: 'document', documentId: root },
  })
  assert.equal(assigned.statusCode, 201, assigned.body)
  assert.equal((await remove(doc(root), reader.cookie)).statusCode, 204)
  assert.equal((await remove(BINDINGS_PATH + '/' + grant)).statusCode, 204)
  assert.equal((await restore()).statusCode, 403)
  assert.equal((await read(doc(root), reader.cookie)).statusCode, 404)
  assert.equal((await send(doc(root) + '/restore', {})).statusCode, 200)
})

test('viewer invitations grant the saved page only and lists disclose only readable parents', async t => {
  const { reader, root, doc, child, read, send, bindSpace, home, tree } = await fixture(t)
  const invite = await send(doc(child) + '/invitations', { email: reader.email, role: 'viewer' })
  assert.equal(invite.statusCode, 201)
  assert.equal((await send('/api/invitations/' + invite.json().id + '/accept', {}, reader.cookie)).statusCode, 200)
  const detail = await read(doc(child), reader.cookie)
  assert.equal(detail.statusCode, 200)
  assert.equal(detail.json().capabilities.canReview, false)
  assert.equal(detail.json().parentId, null)
  for (const suffix of ['/versions', '/comments']) {
    assert.equal((await read(doc(child) + suffix, reader.cookie)).statusCode, 403)
  }
  assert.equal((await tree())[0].parentId, null)
  for (const view of ['shared', 'all', 'recent']) {
    assert.equal((await home(view)).find(p => p.id === child)?.parentId, null)
  }
  await bindSpace('DocViewer')
  const shared = await home('shared')
  assert.equal(shared.length, 1)
  assert.equal(shared[0].parentId, root, 'a readable parent outside Shared with Me still counts')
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
  assert.equal((await remove(doc(child))).statusCode, 204)
  assert.equal((await read(published)).json().pages.length, 1)
  assert.equal((await read(doc(child))).statusCode, 404)
  assert.equal((await read(doc(leaf) + '?shareRef=' + branch.link.id, cookie)).statusCode, 404)
  assert.equal((await read(media, cookie)).statusCode, 404)
  assert.equal((await send(doc(child) + '/restore', {})).statusCode, 200)
  assert.equal((await read(media, cookie)).statusCode, 404)
  assert.equal((await send(doc(leaf) + '/restore', {})).statusCode, 200)
  assert.equal((await read(media, cookie)).statusCode, 200)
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

test('mentions list only independently authorized reviewers and never require the global directory', async t => {
  const { owner, reader, db, app, read, send, remove, doc, bind, root, child, other } = await fixture(t)
  const path = doc(root) + '/mentions'
  const people = async (url = path, cookie = owner.cookie) => {
    const res = await read(url, cookie)
    assert.equal(res.statusCode, 200, res.body)
    assert.match(String(res.headers['cache-control']), /no-store/)
    return res.json().items
  }

  assert.equal((await read('/api/access/people', owner.cookie)).statusCode, 403)
  assert.equal((await read(path)).statusCode, 401)
  assert.equal((await read(path, reader.cookie)).statusCode, 403)
  assert.deepEqual(await people(), [])
  const viewer = await bind('self', [], 'DocViewer')
  assert.deepEqual(await people(), [])
  await remove(BINDINGS_PATH + '/' + viewer)
  const reviewer = await bind('subtree', [child])
  assert.equal((await read(path, reader.cookie)).statusCode, 403)
  assert.deepEqual(await people(), [{ id: reader.id, handle: 'robin', name: 'robin' }])
  assert.deepEqual(await people(doc(child) + '/mentions'), [])
  assert.deepEqual(await people(doc(other) + '/mentions'), [])
  assert.deepEqual(await people(path + '?q=%25'), [])
  assert.equal((await people(path + '?q=ROB')).length, 1)
  assert.equal((await read(path + '?q=' + 'a'.repeat(65), owner.cookie)).statusCode, 400)
  await remove(BINDINGS_PATH + '/' + reviewer)

  const { rows: [group] } = await db.query<{ id: string }>("INSERT INTO groups (name) VALUES ('Observers') RETURNING id")
  await db.query('INSERT INTO group_memberships(group_id, user_id) VALUES ($1, $2)', [group.id, reader.id])
  await db.query(`INSERT INTO bindings(subject, group_id, role_id, document_id, document_reach)
                  VALUES ('group', $1, $2, $3, 'subtree')`, [group.id, await systemRoleId(db, 'DocCommenter'), root])
  await db.query("UPDATE users SET name = '林 Robin' WHERE id = $1", [reader.id])
  assert.deepEqual(await people(doc(child) + '/mentions?q=' + encodeURIComponent('林')),
    [{ id: reader.id, handle: 'robin', name: '林 Robin' }])
  assert.deepEqual(await people(path, reader.cookie), [{ id: owner.id, handle: 'olive', name: 'olive' }])
  await db.query('UPDATE users SET disabled_at = now() WHERE id = $1', [reader.id])
  assert.deepEqual(await people(), [])
  await db.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [reader.id])
  await db.query('DELETE FROM group_memberships WHERE group_id = $1', [group.id])
  assert.deepEqual(await people(), [])

  const link = await send(doc(root) + '/shares', { role: 'commenter', accessScope: 'anyone' })
  const session = await openShare(app, link.json().token)
  const withRef = path + '?shareRef=' + session.ref
  assert.equal((await read(withRef, session.cookie)).statusCode, 401)
  assert.deepEqual(await people(withRef, reader.cookie + '; ' + session.cookie), [{ id: owner.id, handle: 'olive', name: 'olive' }])
  assert.deepEqual(await people(), [], 'a temporary share does not make someone a recipient')
})

test('Markdown replies preserve file ownership, including links to other documents', async t => {
  const { app, owner, reader, read, send, remove, doc, bind, root, other } = await fixture(t)
  const upload = (id: string, cookie: string) => app.inject({
    method: 'POST', url: '/api/attachments?documentId=' + id,
    headers: { cookie, 'content-type': 'text/plain', 'x-attachment-filename': 'notes.txt' },
    payload: 'Notes',
  })
  const file = (await upload(root, owner.cookie)).json<{ url: string }>().url
  const privateFile = (await upload(other, owner.cookie)).json<{ url: string }>().url
  const grant = await bind('self', [], 'DocCommenter')
  const threads = doc(root) + '/comments'
  const thread = await send(threads, { body: 'Review these notes' })
  const body = `| File |\n| --- |\n| [notes](${file}) |\n| [other](${privateFile}) |`
  const reply = await send(threads + '/' + thread.json().id + '/replies', { body }, reader.cookie)
  assert.equal(reply.statusCode, 201, reply.body)
  assert.equal((await read(threads, reader.cookie)).json().threads[0].messages[1].body, body)
  assert.equal((await upload(root, reader.cookie)).statusCode, 403)
  assert.equal((await read(file, reader.cookie)).statusCode, 200)
  assert.equal((await read(privateFile, reader.cookie)).statusCode, 404)
  await remove(BINDINGS_PATH + '/' + grant)
  assert.equal((await read(file, reader.cookie)).statusCode, 404)
})

test('mentions in comments and replies use the editor grammar and recheck access on delivery', async t => {
  const { reader, read, send, remove, doc, bind, root } = await fixture(t)
  const grant = await bind('self')
  const inbox = async () => (await read('/api/notifications', reader.cookie)).json<{ notifications: Array<{ kind: string }> }>().notifications.filter(n => n.kind === 'mention').length
  const threads = doc(root) + '/comments'
  const thread = await send(threads, { body: 'Skip `@robin`, user@robin.test and @robin/pkg' })
  assert.equal(thread.statusCode, 201)
  assert.equal(await inbox(), 0)
  const reply = await send(threads + '/' + thread.json().id + '/replies', { body: 'Hi **@Robin**, @robin.' })
  assert.equal(reply.statusCode, 201)
  assert.deepEqual(reply.json().mentions, ['Robin'])
  assert.equal(await inbox(), 1)
  await remove(BINDINGS_PATH + '/' + grant)
  await send(threads, { body: 'Another @robin' })
  await bind('self')
  assert.equal(await inbox(), 1, 'revoked recipients never receive the private snippet')
})

test('message edits notify only newly added mentions, including retries', async t => {
  const { app, reader, owner, read, doc, bind, root } = await fixture(t)
  await bind('self')
  const base = doc(root) + '/comments'
  const thread = (await app.inject({
    method: 'POST', url: base, headers: { cookie: owner.cookie }, payload: { body: 'First' },
  })).json()
  const edit = async (body: string) => {
    const res = await app.inject({
      method: 'PATCH', url: base + '/' + thread.id + '/messages/' + thread.messages[0].id,
      headers: { cookie: owner.cookie }, payload: { body },
    })
    assert.equal(res.statusCode, 204, res.body)
  }
  const inbox = async () => (await read('/api/notifications', reader.cookie)).json<{ notifications: Array<{ kind: string }> }>().notifications.filter(n => n.kind === 'mention').length
  await edit('~~~text\n@robin\n~~~\n\n![@robin](/map.png)\n\n[notes](https://example.org/@robin)')
  assert.equal(await inbox(), 0)
  await edit('| Review |\n| --- |\n| Could @robin check this? |')
  await edit('| Review |\n| --- |\n| Could @robin check this? |')
  await edit('Thank you, @ROBIN.')
  assert.equal(await inbox(), 1)
})

test('publication cannot keep a former reviewer in a room or expose comment notifications', { timeout: 20_000 }, async t => {
  const { app, collab, owner, reader, db, bind, doc, root, leaf, read, send, remove } = await fixture(t)
  const grantId = await bind('subtree')
  const notification = createNotificationRepository(db)
  const mention = () => notification.notifyMentions({
    handles: ['robin'], actorId: owner.id, actorName: 'Olive', documentId: leaf,
    documentTitle: 'Mistletoe', snippet: 'Private discussion',
  })
  const inbox = async () => (await read('/api/notifications', reader.cookie)).json<{ notifications: Array<{ kind: string }> }>().notifications.filter(n => n.kind === 'mention').length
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

  // Document writing, suggesting and moderating are independent from posting.
  await db.query('UPDATE roles SET permissions = $2 WHERE id = $1', [
    role.rows[0].id, JSON.stringify(['doc.read', 'doc.review', 'doc.write', 'doc.suggest', 'doc.delete']
      .map(capability => ({ capability, conditions: [] }))),
  ])
  const path = doc(root) + '/comments'
  const thread = (await send(path, { body: 'Restricted' })).json()
  const view = (await read(path, reader.cookie)).json().threads[0]
  assert.equal(view.canDelete, false)
  assert.equal(view.messages[0].canDelete, false)
  assert.equal((await send(path + '/' + thread.id + '/replies', { body: 'No' }, reader.cookie)).statusCode, 403)
})

test('the room acknowledges the committed merge, preserves renames, and includes offline deletes', { timeout: 35000 }, async t => {
  const { app, db, root, bind, collab, owner, reader, send, doc } = await fixture(t)
  await bind('self', [], 'DocEditor')
  collab.attach(app.server)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const connect = async (cookie: string) => {
    const ws = new WebSocket(address.replace(/^http/, 'ws') + '/ws/docs/' + root, { headers: { cookie } })
    t.after(() => { ws.terminate() })
    await once(ws, 'open')
    return ws
  }
  function waitFor(ws: WebSocket, expected: RoomEvent) {
    return new Promise<void>(resolve => {
      const receive = (raw: WebSocket.RawData, binary: boolean) => {
        if (binary) return
        const event: RoomEvent = JSON.parse(raw.toString())
        if (event.type !== expected.type) return
        assert.deepEqual(event, expected)
        ws.off('message', receive)
        resolve()
      }
      ws.on('message', receive)
    })
  }
  function checkpoint(ws: WebSocket, id: number, update: Uint8Array) {
    const ack = waitFor(ws, { type: 'saved', id })
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, 0)
    syncProtocol.writeUpdate(frame, update)
    ws.send(encoding.toUint8Array(frame))
    ws.send('checkpoint:' + id)
    return ack
  }
  const getRow = async () => {
    const { rows: [row] } = await db.query<{ markdown: string; title: string; word_count: number; yjs_state: Buffer }>(
      'SELECT markdown, title, word_count, yjs_state FROM documents WHERE id = $1', [root])
    return row
  }
  const one = await connect(owner.cookie)
  const two = await connect(reader.cookie)
  const title = 'Field notes'
  const renamed = waitFor(two, { type: 'title', title })
  const response = await app.inject({ method: 'PATCH', url: doc(root), headers: { cookie: owner.cookie }, payload: { title } })
  assert.equal(response.statusCode, 200)
  await renamed

  // Neither peer knows the other's change. Each update depends on the common seed.
  function edit(change: (text: Y.XmlText) => void) {
    const draft = loadRoomDocument(null, 'Fieldwork')
    const vector = Y.encodeStateVector(draft)
    const paragraph = draft.getXmlFragment('prosemirror').get(0) as Y.XmlElement
    change(paragraph.get(0) as Y.XmlText)
    const update = Y.encodeStateAsUpdate(draft, vector)
    draft.destroy()
    return update
  }
  const left = edit(text => text.insert(0, 'Spring '))
  const right = edit(text => text.insert(text.length, ' report'))
  await Promise.all([checkpoint(one, 1, left), checkpoint(two, 1, right)])
  const row = await getRow()
  assert.equal(row.title, title)
  assert.equal(row.markdown, 'Spring Fieldwork report')
  assert.equal(row.word_count, 3)
  const restored = loadRoomDocument(row.yjs_state, '')
  assert.equal(roomMarkdown(restored), row.markdown)
  restored.destroy()

  // A delete-only update changes no state-vector clock. It still needs an ACK.
  const offline = edit(text => text.delete(0, 5))
  const reconnected = await connect(reader.cookie)
  await checkpoint(reconnected, 2, offline)
  const merged = await getRow()
  assert.equal(merged.markdown, 'Spring work report')
  assert.equal(merged.title, title)
  const named = await send(doc(root) + '/versions', { label: 'After reconnect' })
  assert.equal(named.statusCode, 201)
  const { rows: [version] } = await db.query('SELECT title, markdown, yjs_state FROM document_versions WHERE id = $1', [named.json().id])
  assert.equal(version.markdown, merged.markdown)
  assert.equal(version.title, title)
  assert.deepEqual(version.yjs_state, merged.yjs_state)

  // The transaction must roll back both representations, retain the dirty
  // room, and acknowledge the original checkpoint after a successful retry.
  await db.query(`CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'simulated storage failure'; END $$;
    CREATE TRIGGER offline BEFORE UPDATE OF yjs_state ON documents
      FOR EACH ROW EXECUTE FUNCTION fail_write()`)
  const failed = waitFor(one, { type: 'save-error', id: 3 })
  const retried = checkpoint(one, 3, edit(text => text.insert(0, 'More ')))
  await failed
  assert.deepEqual(await getRow(), merged)
  await db.query('DROP TRIGGER offline ON documents')
  await retried
  const final = await getRow()
  assert.match(final.markdown, /More /)
  const verified = loadRoomDocument(final.yjs_state, '')
  assert.equal(roomMarkdown(verified), final.markdown)
  verified.destroy()

  // Hold the row lock until a real save is in flight. A newer checkpoint
  // must wait for the next transaction, even when the first one succeeds.
  const blocker = await db.connect()
  let lastSave: Promise<void>
  try {
    await blocker.query('BEGIN')
    await blocker.query('SELECT id FROM documents WHERE id = $1 FOR UPDATE', [root])
    const firstSave = checkpoint(one, 4, edit(text => text.insert(0, 'Early ')))
    const { rows: [backend] } = await blocker.query('SELECT pg_backend_pid() AS id')
    const deadline = Date.now() + 5000
    while (true) {
      const waiting = await db.query(`SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`, [backend.id])
      if (waiting.rowCount) break
      assert.ok(Date.now() < deadline, 'expected a blocked room write')
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    lastSave = checkpoint(two, 5, edit(text => text.insert(0, 'Late ')))
    const received = once(two, 'pong')
    two.ping()
    await received
    assert.deepEqual(await getRow(), final)
    await blocker.query('COMMIT')
    await firstSave
  } catch (error) {
    await blocker.query('ROLLBACK')
    throw error
  } finally {
    blocker.release()
  }
  await lastSave
  const latest = await getRow()
  assert.match(latest.markdown, /Early /)
  assert.match(latest.markdown, /Late /)
  const fromDisk = loadRoomDocument(latest.yjs_state, '')
  assert.equal(roomMarkdown(fromDisk), latest.markdown)
  fromDisk.destroy()
})

test('comment actions enforce ownership for users, guests and moderators across live and HTTP clients', { timeout: 20000 }, async t => {
  const { app, collab, owner, reader, root, doc, bind, read, send, remove } = await fixture(t)
  await bind('self', [], 'DocCommenter')
  const path = doc(root) + '/comments'
  const patch = (url: string, payload: object, cookie = reader.cookie) =>
    app.inject({ url, method: 'PATCH', payload, headers: { cookie } })
  collab.attach(app.server)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  const connect = async (cookie: string) => {
    const ws = new WebSocket(address.replace(/^http/, 'ws') + '/ws/docs/' + root, { headers: { cookie } })
    t.after(() => { ws.terminate() })
    await once(ws, 'open')
    return ws
  }
  const editor = await connect(owner.cookie)
  const commenter = await connect(reader.cookie)
  const changed = new Promise<void>(resolve => {
    commenter.on('message', (raw, binary) => {
      if (!binary && JSON.parse(raw.toString()).type === 'comments-changed') {
        assert.deepEqual(JSON.parse(raw.toString()), { type: 'comments-changed' })
        resolve()
      }
    })
  })
  const first = await send(path, { quoteText: 'Fieldwork', body: 'First note' })
  assert.equal(first.statusCode, 201, first.body)
  await changed
  const thread = path + '/' + first.json().id
  const firstMessage = thread + '/messages/' + first.json().messages[0].id
  const list = async (cookie: string) => (await read(path, cookie)).json().threads[0]
  const view = await list(reader.cookie)
  assert.equal(view.canDelete, false)
  assert.equal(view.canChangeColor, false)
  assert.equal(view.messages[0].canEdit, false)
  assert.equal(view.messages[0].canDelete, false)
  assert.equal((await patch(thread, { color: 'green' })).statusCode, 403)
  assert.equal((await remove(thread, reader.cookie)).statusCode, 403)
  assert.equal((await patch(firstMessage, { body: 'Changed' })).statusCode, 403)
  assert.equal((await remove(firstMessage, reader.cookie)).statusCode, 403)
  assert.equal((await patch(thread, { color: 'green' }, owner.cookie)).statusCode, 204)
  assert.equal((await patch(thread, { status: 'resolved' })).statusCode, 204)
  assert.equal((await send(thread + '/replies', { body: 'Late' }, reader.cookie)).statusCode, 409)
  assert.equal((await list(owner.cookie)).messages[0].canEdit, false)
  assert.equal((await patch(thread, { status: 'open' })).statusCode, 204)

  const [a, b] = await Promise.all([
    send(thread + '/replies', { body: 'From Robin' }, reader.cookie),
    send(thread + '/replies', { body: 'From Olive' }, owner.cookie),
  ])
  assert.equal(a.json().authorId, reader.id)
  assert.equal(b.json().authorId, owner.id)
  assert.equal((await list(reader.cookie)).messages.length, 3)
  const message = thread + '/messages/' + a.json().id
  assert.equal((await patch(message, { body: 'Rewritten' }, owner.cookie)).statusCode, 403)
  assert.equal((await patch(message, { body: 'Edited' })).statusCode, 204)
  const other = await send(path, { body: 'Another thread' }, reader.cookie)
  assert.equal((await remove(path + '/' + other.json().id + '/messages/' + a.json().id)).statusCode, 404)
  assert.equal((await remove(path + '/' + other.json().id, reader.cookie)).statusCode, 204)
  assert.equal((await remove(message, owner.cookie)).statusCode, 204)

  const link = (await send(doc(root) + '/shares', { role: 'commenter', accessScope: 'anyone' })).json()
  const guest = await openShare(app, link.token)
  const second = await openShare(app, link.token)
  const query = '?shareRef=' + guest.ref
  const note = (await send(path + query, { body: 'Guest note' }, guest.cookie)).json()
  assert.equal(note.createdBy, null)
  assert.equal(note.messages[0].canEdit, false)
  assert.equal(note.canDelete, false)
  for (const { cookie } of [guest, second]) {
    assert.equal((await patch(path + '/' + note.id + '/messages/' + note.messages[0].id + query, { body: 'No' }, cookie)).statusCode, 403)
    assert.equal((await remove(path + '/' + note.id + query, cookie)).statusCode, 403)
  }

  // A socket with either role must never introduce an alternative discussion.
  for (const ws of [commenter, editor]) {
    const y = new Y.Doc()
    y.getMap('markora-comments').set(first.json().id, { status: 'resolved' })
    const frame = encoding.createEncoder()
    encoding.writeVarUint(frame, 0)
    syncProtocol.writeUpdate(frame, Y.encodeStateAsUpdate(y))
    const closed = once(ws, 'close')
    ws.send(encoding.toUint8Array(frame))
    assert.equal((await closed)[0], 4003)
    y.destroy()
  }
  assert.equal((await list(owner.cookie)).status, 'open')
  assert.equal((await list(owner.cookie)).messages[0].body, 'First note')
})

test('highlight merge and replacement require permission on every thread and preserve reply authorship', async t => {
  const { owner, reader, root, doc, bind, read, send } = await fixture(t)
  await bind('self', [], 'DocCommenter')
  const path = doc(root) + '/comments'
  const post = async (body: string, cookie: string) => (await send(path, { body, quoteText: 'Fieldwork' }, cookie)).json()
  const one = await post('First', reader.cookie)
  const two = await post('Second', owner.cookie)
  const snapshot = ({ id, updatedAt }: { id: string; updatedAt: string }) => ({ id, updatedAt })
  const combine = (mode: string, cookie: string, threads = [one, two]) =>
    send(path, { body: 'Combined', quoteText: 'Fieldwork', overlap: { mode, threads: threads.map(snapshot) } }, cookie)
  for (const mode of ['merge', 'replace']) {
    assert.equal((await combine(mode, reader.cookie)).statusCode, 403)
  }
  const list = async () => (await read(path, owner.cookie)).json().threads
  assert.equal((await list()).length, 2)
  await send(path + '/' + two.id + '/replies', { body: 'A late reply' }, reader.cookie)
  assert.equal((await combine('replace', owner.cookie)).statusCode, 409)
  const merged = await combine('merge', owner.cookie, await list())
  assert.equal(merged.statusCode, 201, merged.body)
  assert.deepEqual(merged.json().messages.map((m: { authorId: string }) => m.authorId), [reader.id, owner.id, reader.id, owner.id])
  assert.equal((await list()).length, 1)
})

test('Permissions reports active reach without granting authority, exposing inherited identities or counting exclusions', async t => {
  const { owner, reader, bind, bindSpace, read, send, remove, doc, root, child, leaf, other } = await fixture(t)
  const path = '/api/permissions/documents'
  const overview = async (cookie = owner.cookie) => {
    const res = await read(path, cookie)
    assert.equal(res.statusCode, 200, res.body)
    assert.equal(res.headers['cache-control'], 'no-store')
    return res.json<{ documents: import('../shared/drive.ts').ManagedDocument[] }>().documents
  }
  assert.equal((await read(path)).statusCode, 401)
  assert.equal((await overview()).length, 4)
  await bind('subtree', [leaf])
  assert.deepEqual(await overview(reader.cookie), [])
  const link = (await send(doc(root) + '/shares', {
    role: 'viewer', accessScope: 'anyone', password: 'sample-link-password', reach: 'subtree', excludedIds: [leaf],
  })).json().link
  const publication = (await send(doc(root) + '/publish', { reach: 'subtree', excludedIds: [leaf] })).json()
  const rows = await overview()
  const first = rows.find(d => d.id === root)!
  assert.deepEqual(first.collaborators, [{ name: 'robin', username: 'robin' }])
  assert.equal(first.workspace, false)
  assert.equal(first.coversSubtree, true)
  assert.equal(first.protectedLinks, 1)
  assert.deepEqual(first.directLinks, [link.id])
  assert.deepEqual(first.directPublications, [publication.id])
  const second = rows.find(d => d.id === child)!
  assert.equal(second.inherited, true)
  assert.deepEqual(second.managedSources, [root])
  assert.equal(second.published, true)
  assert.equal(second.links, 1)
  assert.deepEqual(second.directLinks, [])
  assert.deepEqual(second.directPublications, [])
  assert.deepEqual(second.collaborators, [])
  for (const row of rows.filter(d => d.id === leaf || d.id === other)) {
    assert.equal(row.inherited || row.published || row.workspace, false)
    assert.equal(row.links, 0)
    assert.deepEqual(row.collaborators, [])
  }
  await bind('children', [], 'DocManager')
  const limited = await overview(reader.cookie)
  assert.deepEqual(limited.map(d => d.id), [child])
  assert.equal(JSON.stringify(limited).includes(link.id), false)
  assert.deepEqual(limited[0].managedSources, [])
  assert.equal((await remove(doc(root) + '/shares/' + link.id)).statusCode, 204)
  assert.equal((await remove(BINDINGS_PATH + '/' + publication.id)).statusCode, 204)
  assert.equal((await overview()).some(d => d.published || d.links), false)
  await bindSpace('DocViewer')
  assert.ok((await overview()).every(d => d.workspace))
  assert.equal((await remove(doc(other))).statusCode, 204)
  assert.equal((await overview()).length, 3)
})

test('Drive filters before pagination, orders favorites, and protects restored pages from stale permanent deletion', async t => {
  const { owner, reader, app, bind, read, send, remove, doc, root, child, leaf, other } = await fixture(t)
  const list = async (query: string, cookie = owner.cookie) => {
    const res = await read('/api/docs?' + query, cookie)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<import('../shared/drive.ts').DriveResult>()
  }
  assert.equal((await list('limit=2&sort=title')).hasMore, true)
  const last = await list('limit=2&offset=2&sort=title')
  assert.equal(last.hasMore, false)
  assert.deepEqual(last.documents.map(d => d.id), [leaf, other])
  assert.equal((await list('q=OLIVE&owner=mine')).documents.length, 4)
  assert.equal((await list('owner=others')).documents.length, 0)
  assert.equal((await list('q=%25')).documents.length, 0)
  assert.equal((await read('/api/docs?limit=10000', owner.cookie)).statusCode, 400)
  await bind('children', [], 'DocViewer')
  assert.equal((await list('q=Fieldwork', reader.cookie)).documents.length, 0)
  const shared = (await list('view=shared', reader.cookie)).documents[0]
  assert.equal(shared.parentTitle, null)
  assert.equal(shared.capabilities.canDelete, false)
  assert.equal(shared.accessSource, 'parent')
  const favorite = '/api/favorites/doc/' + child
  assert.equal((await app.inject({ method: 'PUT', url: favorite, headers: { cookie: owner.cookie } })).statusCode, 204)
  const saved = (await list('view=favorites')).documents
  assert.deepEqual(saved.map(d => d.id), [child])
  assert.ok(saved[0].favoritedAt)
  assert.equal((await remove(doc(root))).statusCode, 204)
  assert.deepEqual((await list('view=favorites')).documents, [])
  const deleted = (await list('view=trash')).documents
  assert.equal(deleted.find(d => d.id === child)?.needsParentRestore, true)
  assert.ok(deleted.every(d => !d.excerpt))
  assert.equal((await send(doc(root) + '/restore', {})).statusCode, 200)
  assert.equal((await remove(doc(root) + '?purge=1')).statusCode, 404)
  assert.equal((await read(doc(root), owner.cookie)).statusCode, 200)
})

test('Home counts follow the same search and grants as each Drive list, independent of pagination', async t => {
  const { app, owner, reader, bind, read, send, remove, doc, child, leaf, other } = await fixture(t)
  const list = async (query: string, cookie = reader.cookie) => {
    const res = await read('/api/docs?' + query, cookie)
    assert.equal(res.statusCode, 200, res.body)
    return res.json<import('../shared/drive.ts').DriveResult>()
  }
  const owned = await list('counts=home&owner=mine&limit=1&offset=2', owner.cookie)
  assert.equal(owned.documents.length, 1)
  assert.equal(owned.hasMore, true)
  assert.deepEqual(owned.homeCounts, { recent: 4, owned: 4, shared: 0, favorites: 0 })
  assert.equal((await list('view=recent')).homeCounts, undefined)

  const branch = await bind('descendants', [leaf], 'DocViewer')
  assert.equal((await send(doc(other) + '/publish', { reach: 'self' })).statusCode, 200)
  const zero = { recent: 0, owned: 0, shared: 0, favorites: 0 }
  const inherited = { ...zero, recent: 1, shared: 1 }
  const empty = await list('counts=home&owner=mine')
  assert.deepEqual(empty.documents, [])
  assert.deepEqual(empty.homeCounts, inherited)
  // Hidden parent, excluded descendant, public-only grant, literal wildcard.
  for (const q of ['Fieldwork', 'Mistletoe', 'Spare', '%25']) {
    assert.deepEqual((await list('counts=home&q=' + q)).homeCounts, zero)
  }
  assert.deepEqual((await list('counts=home&q=OLIVE')).homeCounts, inherited)
  assert.equal((await app.inject({ method: 'PUT', url: '/api/favorites/doc/' + child, headers: { cookie: reader.cookie } })).statusCode, 204)
  const starred = { ...inherited, favorites: 1 }
  for (const view of ['recent', 'shared', 'favorites'] as const) {
    const res = await list('counts=home&q=hedge&view=' + view)
    assert.deepEqual(res.homeCounts, starred)
    assert.deepEqual(res.documents.map(d => d.id), [child])
    assert.equal((await list('view=' + view)).documents.length, res.homeCounts[view])
  }
  assert.equal((await remove(doc(child))).statusCode, 204)
  assert.deepEqual((await list('counts=home')).homeCounts, zero)
  assert.equal((await send(doc(child) + '/restore', {})).statusCode, 200)
  assert.deepEqual((await list('counts=home')).homeCounts, starred)
  assert.equal((await remove(BINDINGS_PATH + '/' + branch)).statusCode, 204)
  assert.deepEqual((await list('counts=home')).homeCounts, zero)
  assert.equal((await read('/api/docs?view=trash&counts=home', reader.cookie)).statusCode, 400)
})

test('tree, drive and editor agree on document actions, hidden parents and personal favorites', async t => {
  const { app, owner, reader, bind, read, doc, tree, root, child, spaceId, send, remove } = await fixture(t)
  const binding = await bind('children', [], 'DocViewer')
  const [viewer] = await tree()
  assert.equal(viewer.id, child)
  assert.equal(viewer.parentId, null)
  assert.equal(viewer.isFavorite, false)
  assert.deepEqual(viewer.capabilities, {
    canWrite: false, canDelete: false, canShare: false, canManageAccess: false,
    canCreateChild: false, canDuplicate: false,
  })
  const verify = async (node: DocumentTreeNode, cookie: string) => {
    const detail = (await read(doc(node.id), cookie)).json<import('../shared/documents.ts').DocumentDetail>()
    const drive = (await read('/api/docs?view=recent', cookie)).json<import('../shared/drive.ts').DriveResult>()
    const item = drive.documents.find(d => d.id === node.id)
    assert.ok(item)
    for (const source of [item, detail]) {
      assert.equal(source.parentId, node.parentId)
      assert.equal(source.title, node.title)
      assert.equal(source.isFavorite, node.isFavorite)
      for (const key of Object.keys(node.capabilities) as (keyof typeof node.capabilities)[]) {
        assert.equal(source.capabilities[key], node.capabilities[key], key)
      }
    }
  }
  const star = '/api/favorites/doc/' + child
  assert.equal((await app.inject({ method: 'PUT', url: star, headers: { cookie: reader.cookie } })).statusCode, 204)
  const [saved] = await tree()
  assert.equal(saved.isFavorite, true)
  await verify(saved, reader.cookie)
  const mine = (await read('/api/spaces/' + spaceId + '/tree', owner.cookie)).json<{ tree: DocumentTreeNode[] }>().tree
  const original = mine.find(d => d.id === root)!.children[0]
  assert.equal(original.isFavorite, false)
  assert.equal(original.capabilities.canWrite, true)
  assert.equal(original.capabilities.canManageAccess, true)
  await verify(original, owner.cookie)
  const rename = (cookie: string) => app.inject({ method: 'PATCH', url: doc(child), headers: { cookie }, payload: { title: 'Updated field notes' } })
  assert.equal((await rename(reader.cookie)).statusCode, 403)
  assert.equal((await send(doc(child) + '/move', { targetParentId: null, confirmAccessChange: true }, reader.cookie)).statusCode, 403)
  assert.equal((await rename(owner.cookie)).statusCode, 200)
  assert.equal((await tree())[0].title, 'Updated field notes')
  assert.equal((await remove(BINDINGS_PATH + '/' + binding)).statusCode, 204)
  assert.deepEqual(await tree(), [])
  assert.equal((await read('/api/docs?view=favorites', reader.cookie)).json().documents.length, 0)
})

test('whole-document discussions share review policy and counts but never take part in highlighting', async t => {
  const { app, root, doc, bind, send, read, remove, owner, reader } = await fixture(t)
  const path = doc(root) + '/comments'
  const list = async () => (await read(path, reader.cookie)).json().threads
  const count = async () => (await read(doc(root), reader.cookie)).json().openCommentCount
  const comment = (await send(path, { body: 'A **document** note' })).json()
  assert.equal(comment.target, 'document')
  assert.equal(comment.canChangeColor, false)
  assert.equal(comment.anchor, null)
  const thread = path + '/' + comment.id
  const patch = (payload: object) => app.inject({ method: 'PATCH', url: thread, headers: { cookie: owner.cookie }, payload })
  assert.equal((await patch({ color: 'green' })).statusCode, 403)
  assert.equal((await send(path, { quoteText: '  ', color: 'blue', body: 'Invalid' })).statusCode, 400)
  const overlap = { mode: 'replace', threads: [{ id: comment.id, updatedAt: comment.updatedAt }] }
  for (const input of [{}, { quoteText: 'Fieldwork' }]) {
    assert.equal((await send(path, { ...input, body: 'Invalid', overlap })).statusCode, 400)
  }
  const passage = (await send(path, { quoteText: 'Old text', body: 'An orphaned passage' })).json()
  assert.equal(passage.target, 'passage')
  assert.equal(passage.canChangeColor, true)
  await bind('self')
  assert.equal((await list()).length, 2)
  assert.equal(await count(), 2)
  assert.equal((await send(path, { body: 'Cannot post' }, reader.cookie)).statusCode, 403)
  assert.equal((await patch({ status: 'resolved' })).statusCode, 204)
  assert.equal(await count(), 1)
  assert.equal((await send(thread + '/replies', { body: 'Closed' })).statusCode, 409)
  assert.equal((await patch({ status: 'open' })).statusCode, 204)
  const reply = (await send(thread + '/replies', { body: 'Following up' })).json()
  assert.equal(await count(), 2)
  assert.equal((await remove(thread + '/messages/' + reply.id)).statusCode, 204)
  assert.equal((await remove(thread + '/messages/' + comment.messages[0].id)).statusCode, 204)
  assert.equal(await count(), 1)
  assert.equal((await list())[0].id, passage.id)
})

test('sidebar pins are personal, independent of favorites, and filtered after revocation or trash', async t => {
  const { app, root, child, doc, read, remove, bind, reader, owner, home } = await fixture(t)
  const path = '/api/sidebar-pins'
  const pin = (id: string) => app.inject({ method: 'PUT', url: path + '/' + id, headers: { cookie: reader.cookie } })
  const pins = async (cookie = reader.cookie) => (await read(path, cookie)).json().pins
  assert.equal((await read(path)).statusCode, 401)
  assert.equal((await pin(root)).statusCode, 404)
  const grant = await bind('self')
  assert.equal((await pin(child)).statusCode, 404)
  assert.equal((await pin(root)).statusCode, 204)
  assert.equal((await pin(root)).statusCode, 204)
  assert.deepEqual(await pins(), [{ id: root, title: 'Fieldwork' }])
  assert.deepEqual(await pins(owner.cookie), [])
  assert.deepEqual(await home('favorites'), [])
  assert.equal((await read(doc(root), owner.cookie)).json().isPinned, false)
  assert.equal((await remove(BINDINGS_PATH + '/' + grant)).statusCode, 204)
  assert.deepEqual(await pins(), [])
  await bind('self')
  assert.equal((await pins()).length, 1)
  assert.equal((await remove(doc(root))).statusCode, 204)
  assert.deepEqual(await pins(), [])
  assert.equal((await remove(path + '/' + root, reader.cookie)).statusCode, 204)
})
