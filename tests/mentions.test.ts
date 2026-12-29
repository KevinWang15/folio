import assert from 'node:assert/strict'
import test from 'node:test'
import { PEOPLE_PATH } from '#shared/access.ts'
import { docCommentsPath, docMentionsPath, docSharesPath, type CommentMessageView, type CommentThreadView, type CreatedShareLinkResponse } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '#shared/notifications.ts'
import { systemRoleId } from '../backend/access/roles.ts'
import { documentFixture, json, openShare } from './helpers.ts'

test('mentions list only independently authorized reviewers and never require the global directory', async t => {
  const { owner, reader, db, app, read, send, bind, unbind, root, child, other } = await documentFixture(t)
  const path = docMentionsPath(root)
  const people = async (url = path, cookie = owner.cookie) => {
    const response = await read(url, cookie)
    assert.match(String(response.headers['cache-control']), /no-store/)
    return json<{ items: unknown[] }>(response).items
  }

  assert.equal((await read(PEOPLE_PATH, owner.cookie)).statusCode, 403)
  assert.equal((await read(path)).statusCode, 401)
  assert.equal((await read(path, reader.cookie)).statusCode, 403)
  assert.deepEqual(await people(), [])
  const viewer = await bind('self', [], 'DocViewer')
  assert.deepEqual(await people(), [])
  await unbind(viewer)
  const reviewer = await bind('subtree', [child])
  assert.equal((await read(path, reader.cookie)).statusCode, 403)
  assert.deepEqual(await people(), [{ id: reader.id, handle: 'robin', name: 'robin' }])
  assert.deepEqual(await people(docMentionsPath(child)), [])
  assert.deepEqual(await people(docMentionsPath(other)), [])
  assert.deepEqual(await people(path + '?q=%25'), [])
  assert.equal((await people(path + '?q=ROB')).length, 1)
  assert.equal((await read(path + '?q=' + 'a'.repeat(65), owner.cookie)).statusCode, 400)
  await unbind(reviewer)

  // Group membership and names are set in the database: neither person can manage groups or names.
  const { rows: [group] } = await db.query<{ id: string }>("INSERT INTO groups (name) VALUES ('Observers') RETURNING id")
  await db.query('INSERT INTO group_memberships(group_id, user_id) VALUES ($1, $2)', [group!.id, reader.id])
  await db.query(`INSERT INTO bindings(subject, group_id, role_id, document_id, document_reach)
                  VALUES ('group', $1, $2, $3, 'subtree')`, [group!.id, await systemRoleId(db, 'DocCommenter'), root])
  await db.query("UPDATE users SET name = '林 Robin' WHERE id = $1", [reader.id])
  assert.deepEqual(await people(docMentionsPath(child) + '?q=' + encodeURIComponent('林')), [{ id: reader.id, handle: 'robin', name: '林 Robin' }])
  assert.deepEqual(await people(path, reader.cookie), [{ id: owner.id, handle: 'olive', name: 'olive' }])
  await db.query('UPDATE users SET disabled_at = now() WHERE id = $1', [reader.id])
  assert.deepEqual(await people(), [])
  await db.query('UPDATE users SET disabled_at = NULL WHERE id = $1', [reader.id])
  await db.query('DELETE FROM group_memberships WHERE group_id = $1', [group!.id])
  assert.deepEqual(await people(), [])

  const { token } = json<CreatedShareLinkResponse>(await send(docSharesPath(root), { role: 'commenter', accessScope: 'anyone' }), 201)
  const session = await openShare(app, token)
  const withRef = path + '?shareRef=' + session.ref
  assert.equal((await read(withRef, session.cookie)).statusCode, 401)
  assert.deepEqual(await people(withRef, reader.cookie + '; ' + session.cookie), [{ id: owner.id, handle: 'olive', name: 'olive' }])
  assert.deepEqual(await people(), [], 'a temporary share does not make someone a recipient')
})

test('mentions in comments and replies use the editor grammar and recheck access on delivery', async t => {
  const { reader, read, send, bind, unbind, root } = await documentFixture(t)
  const grant = await bind('self')
  const mentions = async () => json<NotificationsResponse>(await read(NOTIFICATIONS_PATH, reader.cookie)).notifications.filter(n => n.kind === 'mention').length
  const threads = docCommentsPath(root)
  const thread = json<CommentThreadView>(await send(threads, { body: 'Skip `@robin`, user@robin.test and @robin/pkg' }), 201)
  assert.equal(await mentions(), 0)
  const reply = json<CommentMessageView>(await send(threads + '/' + thread.id + '/replies', { body: 'Hi **@Robin**, @robin.' }), 201)
  assert.deepEqual(reply.mentions, ['Robin'])
  assert.equal(await mentions(), 1)
  await unbind(grant)
  json(await send(threads, { body: 'Another @robin' }), 201)
  await bind('self')
  assert.equal(await mentions(), 1, 'revoked recipients never receive the private snippet')
})

test('message edits notify only newly added mentions, including retries', async t => {
  const { reader, read, send, patch, bind, root } = await documentFixture(t)
  await bind('self')
  const threads = docCommentsPath(root)
  const thread = json<CommentThreadView>(await send(threads, { body: 'First' }), 201)
  const edit = async (body: string) => {
    const response = await patch(threads + '/' + thread.id + '/messages/' + thread.messages[0]!.id, { body })
    assert.equal(response.statusCode, 204, response.body)
  }
  const mentions = async () => json<NotificationsResponse>(await read(NOTIFICATIONS_PATH, reader.cookie)).notifications.filter(n => n.kind === 'mention').length
  await edit('~~~text\n@robin\n~~~\n\n![@robin](/map.png)\n\n[notes](https://example.org/@robin)')
  assert.equal(await mentions(), 0)
  await edit('| Review |\n| --- |\n| Could @robin check this? |')
  await edit('| Review |\n| --- |\n| Could @robin check this? |')
  await edit('Thank you, @ROBIN.')
  assert.equal(await mentions(), 1)
})
