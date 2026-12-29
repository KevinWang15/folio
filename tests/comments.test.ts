import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '#shared/attachments.ts'
import { permission } from '#shared/capabilities.ts'
import {
  docCommentsPath,
  docPath,
  docSharesPath,
  type CommentMessageView,
  type CommentThreadView,
  type CreatedShareLinkResponse,
  type DocumentDetail,
} from '#shared/documents.ts'
import { joinRoom, listen } from './collab.ts'
import { documentFixture, json, openShare } from './helpers.ts'

type Threads = { threads: CommentThreadView[] }

test('Markdown replies preserve file ownership, including links to other documents', async t => {
  const { app, owner, reader, read, send, bind, unbind, root, other } = await documentFixture(t)
  const upload = (id: string, cookie: string) => app.inject({
    method: 'POST', url: `${ATTACHMENTS_PATH}?documentId=${id}`,
    headers: { cookie, 'content-type': 'text/plain', 'x-attachment-filename': 'notes.txt' }, payload: 'Notes',
  })
  const file = json<UploadedAttachment>(await upload(root, owner.cookie), 201).url
  const privateFile = json<UploadedAttachment>(await upload(other, owner.cookie), 201).url
  const grant = await bind('self', [], 'DocCommenter')
  const threads = docCommentsPath(root)
  const thread = json<CommentThreadView>(await send(threads, { body: 'Review these notes' }), 201)
  const body = `| File |\n| --- |\n| [notes](${file}) |\n| [other](${privateFile}) |`
  json(await send(threads + '/' + thread.id + '/replies', { body }, reader.cookie), 201)
  assert.equal(json<Threads>(await read(threads, reader.cookie)).threads[0]!.messages[1]!.body, body)
  assert.equal((await upload(root, reader.cookie)).statusCode, 403)
  assert.equal((await read(file, reader.cookie)).statusCode, 200)
  assert.equal((await read(privateFile, reader.cookie)).statusCode, 404)
  await unbind(grant)
  assert.equal((await read(file, reader.cookie)).statusCode, 404)
})

test('a thread is reachable only through its own document', async t => {
  const { send, patch, remove, bind, reader, root, other } = await documentFixture(t)
  await bind('self', [], 'DocCommenter')
  const foreign = json<CommentThreadView>(await send(docCommentsPath(other), { quoteText: 'secret', body: 'Private comment' }), 201)
  const crossed = docCommentsPath(root) + '/' + foreign.id
  assert.equal((await send(crossed + '/replies', { body: 'Injected cross-doc reply' })).statusCode, 404)
  assert.equal((await patch(crossed, { color: 'pink' }, reader.cookie)).statusCode, 404)
  assert.equal((await remove(crossed)).statusCode, 404)
})

test('a reply\'s author comes from the session and cannot be supplied', async t => {
  const { send, bind, reader, root } = await documentFixture(t)
  await bind('self', [], 'DocCommenter')
  const thread = json<CommentThreadView>(await send(docCommentsPath(root), { body: 'Review note', quoteText: 'Fieldwork' }), 201)
  const replies = docCommentsPath(root) + '/' + thread.id + '/replies'
  assert.equal((await send(replies, { authorName: 'Olive', body: 'Hi' }, reader.cookie)).statusCode, 400)
  assert.equal(json<CommentMessageView>(await send(replies, { body: 'Robin reply' }, reader.cookie), 201).authorName, 'robin')
})

test('comment actions enforce ownership for users, guests and moderators across live and HTTP clients', { timeout: 20_000 }, async t => {
  const { app, harness, owner, reader, root, bind, read, send, patch, remove } = await documentFixture(t)
  await bind('self', [], 'DocCommenter')
  const path = docCommentsPath(root)
  const room = await listen(harness)
  const editor = await joinRoom(t, room(root), owner.cookie)
  const commenter = await joinRoom(t, room(root), reader.cookie)
  const changed = commenter.event('comments-changed')
  const first = json<CommentThreadView>(await send(path, { quoteText: 'Fieldwork', body: 'First note' }), 201)
  assert.deepEqual(await changed, { type: 'comments-changed' })
  const thread = path + '/' + first.id
  const firstMessage = thread + '/messages/' + first.messages[0]!.id
  const list = async (cookie: string) => json<Threads>(await read(path, cookie)).threads[0]!
  const view = await list(reader.cookie)
  assert.equal(view.canDelete, false)
  assert.equal(view.canChangeColor, false)
  assert.equal(view.messages[0]!.canEdit, false)
  assert.equal(view.messages[0]!.canDelete, false)
  assert.equal((await patch(thread, { color: 'green' }, reader.cookie)).statusCode, 403)
  assert.equal((await remove(thread, reader.cookie)).statusCode, 403)
  assert.equal((await patch(firstMessage, { body: 'Changed' }, reader.cookie)).statusCode, 403)
  assert.equal((await remove(firstMessage, reader.cookie)).statusCode, 403)
  assert.equal((await patch(thread, { color: 'green' })).statusCode, 204)
  assert.equal((await patch(thread, { status: 'resolved' }, reader.cookie)).statusCode, 204)
  assert.equal((await send(thread + '/replies', { body: 'Late' }, reader.cookie)).statusCode, 409)
  assert.equal((await list(owner.cookie)).messages[0]!.canEdit, false)
  assert.equal((await patch(thread, { status: 'open' }, reader.cookie)).statusCode, 204)

  const [mine, theirs] = await Promise.all([
    send(thread + '/replies', { body: 'From Robin' }, reader.cookie),
    send(thread + '/replies', { body: 'From Olive' }, owner.cookie),
  ])
  const reply = json<CommentMessageView>(mine, 201)
  assert.equal(reply.authorId, reader.id)
  assert.equal(json<CommentMessageView>(theirs, 201).authorId, owner.id)
  assert.equal((await list(reader.cookie)).messages.length, 3)
  const message = thread + '/messages/' + reply.id
  assert.equal((await patch(message, { body: 'Rewritten' })).statusCode, 403)
  assert.equal((await patch(message, { body: 'Edited' }, reader.cookie)).statusCode, 204)
  const another = json<CommentThreadView>(await send(path, { body: 'Another thread' }, reader.cookie), 201)
  assert.equal((await remove(path + '/' + another.id + '/messages/' + reply.id)).statusCode, 404)
  assert.equal((await remove(path + '/' + another.id, reader.cookie)).statusCode, 204)
  assert.equal((await remove(message)).statusCode, 204)

  const { token } = json<CreatedShareLinkResponse>(await send(docSharesPath(root), { role: 'commenter', accessScope: 'anyone' }), 201)
  const guest = await openShare(app, token)
  const second = await openShare(app, token)
  const query = '?shareRef=' + guest.ref
  const note = json<CommentThreadView>(await send(path + query, { body: 'Guest note' }, guest.cookie), 201)
  assert.equal(note.createdBy, null)
  assert.equal(note.messages[0]!.canEdit, false)
  assert.equal(note.canDelete, false)
  for (const { cookie } of [guest, second]) {
    assert.equal((await patch(path + '/' + note.id + '/messages/' + note.messages[0]!.id + query, { body: 'No' }, cookie)).statusCode, 403)
    assert.equal((await remove(path + '/' + note.id + query, cookie)).statusCode, 403)
  }

  // A socket with either role must never introduce an alternative discussion.
  for (const client of [commenter, editor]) {
    const forged = new Y.Doc()
    forged.getMap('markora-comments').set(first.id, { status: 'resolved' })
    client.send(Y.encodeStateAsUpdate(forged))
    assert.equal(await client.closed, 4003)
    forged.destroy()
  }
  assert.equal((await list(owner.cookie)).status, 'open')
  assert.equal((await list(owner.cookie)).messages[0]!.body, 'First note')
})

test('highlight merge and replacement require permission on every thread and preserve reply authorship', async t => {
  const { owner, reader, root, bind, read, send } = await documentFixture(t)
  await bind('self', [], 'DocCommenter')
  const path = docCommentsPath(root)
  const post = async (body: string, cookie: string) => json<CommentThreadView>(await send(path, { body, quoteText: 'Fieldwork' }, cookie), 201)
  const one = await post('First', reader.cookie)
  const two = await post('Second', owner.cookie)
  const combine = (mode: string, cookie: string, threads = [one, two]) => send(path, {
    body: 'Combined', quoteText: 'Fieldwork', overlap: { mode, threads: threads.map(({ id, updatedAt }) => ({ id, updatedAt })) },
  }, cookie)
  for (const mode of ['merge', 'replace']) assert.equal((await combine(mode, reader.cookie)).statusCode, 403)
  const list = async () => json<Threads>(await read(path, owner.cookie)).threads
  assert.equal((await list()).length, 2)
  json(await send(path + '/' + two.id + '/replies', { body: 'A late reply' }, reader.cookie), 201)
  assert.equal((await combine('replace', owner.cookie)).statusCode, 409)
  const merged = json<CommentThreadView>(await combine('merge', owner.cookie, await list()), 201)
  assert.deepEqual(merged.messages.map(m => m.authorId), [reader.id, owner.id, reader.id, owner.id])
  assert.equal((await list()).length, 1)
})

test('whole-document discussions share review policy and counts but never take part in highlighting', async t => {
  const { root, bind, send, read, patch, remove, reader } = await documentFixture(t)
  const path = docCommentsPath(root)
  const list = async () => json<Threads>(await read(path, reader.cookie)).threads
  const count = async () => json<DocumentDetail>(await read(docPath(root), reader.cookie)).openCommentCount
  const comment = json<CommentThreadView>(await send(path, { body: 'A **document** note' }), 201)
  assert.equal(comment.target, 'document')
  assert.equal(comment.canChangeColor, false)
  assert.equal(comment.anchor, null)
  const thread = path + '/' + comment.id
  assert.equal((await patch(thread, { color: 'green' })).statusCode, 403)
  assert.equal((await send(path, { quoteText: '  ', color: 'blue', body: 'Invalid' })).statusCode, 400)
  const overlap = { mode: 'replace', threads: [{ id: comment.id, updatedAt: comment.updatedAt }] }
  for (const input of [{}, { quoteText: 'Fieldwork' }]) {
    assert.equal((await send(path, { ...input, body: 'Invalid', overlap })).statusCode, 400)
  }
  const passage = json<CommentThreadView>(await send(path, { quoteText: 'Old text', body: 'An orphaned passage' }), 201)
  assert.equal(passage.target, 'passage')
  assert.equal(passage.canChangeColor, true)
  await bind('self')
  assert.equal((await list()).length, 2)
  assert.equal(await count(), 2)
  assert.equal((await send(path, { body: 'Cannot post' }, reader.cookie)).statusCode, 403)
  assert.equal((await patch(thread, { status: 'resolved' })).statusCode, 204)
  assert.equal(await count(), 1)
  assert.equal((await send(thread + '/replies', { body: 'Closed' })).statusCode, 409)
  assert.equal((await patch(thread, { status: 'open' })).statusCode, 204)
  const reply = json<CommentMessageView>(await send(thread + '/replies', { body: 'Following up' }), 201)
  assert.equal(await count(), 2)
  assert.equal((await remove(thread + '/messages/' + reply.id)).statusCode, 204)
  assert.equal((await remove(thread + '/messages/' + comment.messages[0]!.id)).statusCode, 204)
  assert.equal(await count(), 1)
  assert.equal((await list())[0]!.id, passage.id)
})

test('reading and moderating discussion need doc.review and doc.comment, not other document permissions', async t => {
  const { db, reader, read, send, grant, role, root } = await documentFixture(t)
  const commentOnly = await role('Comment only', [permission('doc.read'), permission('doc.comment')])
  await grant(commentOnly, { kind: 'document', documentId: root })
  const path = docCommentsPath(root)
  assert.equal((await read(path, reader.cookie)).statusCode, 403)
  assert.equal((await send(path, { body: 'No' }, reader.cookie)).statusCode, 403)

  // Writing, suggesting and deleting pages are independent from posting and moderating.
  await db.query('UPDATE roles SET permissions = $2 WHERE id = $1', [
    commentOnly, JSON.stringify((['doc.read', 'doc.review', 'doc.write', 'doc.suggest', 'doc.delete'] as const).map(capability => permission(capability))),
  ])
  const thread = json<CommentThreadView>(await send(path, { body: 'Restricted' }), 201)
  const view = json<Threads>(await read(path, reader.cookie)).threads[0]!
  assert.equal(view.canDelete, false)
  assert.equal(view.messages[0]!.canDelete, false)
  assert.equal((await send(path + '/' + thread.id + '/replies', { body: 'No' }, reader.cookie)).statusCode, 403)
})
