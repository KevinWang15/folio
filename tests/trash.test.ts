import assert from 'node:assert/strict'
import test from 'node:test'
import { ATTACHMENTS_PATH, type UploadedAttachment } from '#shared/attachments.ts'
import { permission } from '#shared/capabilities.ts'
import { DOCS_PATH, docPath, type DocumentDetail } from '#shared/documents.ts'
import type { DriveResult } from '#shared/drive.ts'
import { documentFixture, json } from './helpers.ts'

test('Trash respects manager reach and exclusions, preserves parent edges, and rechecks revocation', async t => {
  const { reader, bind, unbind, send, read, remove, root, child, leaf, other, home, page } = await documentFixture(t)
  const excluded = await page('Excluded', root)
  const grant = await bind('subtree', [excluded], 'DocManager')
  const restore = (id: string) => send(docPath(id) + '/restore', {}, reader.cookie)
  const trash = async () => new Set((await home('trash')).map(p => p.id))
  assert.equal((await remove(docPath(excluded))).statusCode, 204)
  assert.equal((await remove(docPath(other))).statusCode, 204)
  assert.equal((await remove(docPath(child), reader.cookie)).statusCode, 204)
  assert.deepEqual(await trash(), new Set([child, leaf]))
  assert.equal((await read(docPath(child), reader.cookie)).statusCode, 404)
  assert.equal((await restore(excluded)).statusCode, 403)
  assert.equal((await restore(leaf)).statusCode, 409)
  assert.equal(json<DocumentDetail>(await restore(child)).parentId, root)
  assert.equal(json<DocumentDetail>(await restore(leaf)).parentId, child)
  assert.equal((await remove(docPath(root), reader.cookie)).statusCode, 204)
  assert.deepEqual(await trash(), new Set([root, child, leaf]))
  assert.equal((await restore(root)).statusCode, 200)
  assert.equal((await remove(docPath(leaf) + '?purge=1', reader.cookie)).statusCode, 204)
  await unbind(grant)
  assert.equal((await trash()).size, 0)
  assert.equal((await restore(child)).statusCode, 403)
  assert.equal((await remove(docPath(child) + '?purge=1', reader.cookie)).statusCode, 403)
  // An exclusion can only be selected while its root is visible.
  json(await send(docPath(excluded) + '/restore', {}))
  await bind('children', [excluded], 'DocManager')
  assert.equal((await remove(docPath(excluded))).statusCode, 204)
  assert.deepEqual(await trash(), new Set([child]))
  assert.equal((await restore(child)).statusCode, 200)
})

test('direct managers can restore a page and an unreadable restore stays in Trash', async t => {
  const { reader, read, remove, send, root, bind, unbind, grant, role } = await documentFixture(t)
  const manager = await bind('self', [], 'DocManager')
  const restore = () => send(docPath(root) + '/restore', {}, reader.cookie)
  assert.equal((await remove(docPath(root))).statusCode, 204)
  assert.equal((await restore()).statusCode, 200)
  await grant(await role('Delete only', [permission('doc.delete')]), { kind: 'document', documentId: root })
  assert.equal((await remove(docPath(root), reader.cookie)).statusCode, 204)
  await unbind(manager)
  assert.equal((await restore()).statusCode, 403)
  assert.equal((await read(docPath(root), reader.cookie)).statusCode, 404)
  json(await send(docPath(root) + '/restore', {}))
})

test('Trash shows only pages the person may delete', async t => {
  const { remove, bind, root, home } = await documentFixture(t)
  await bind('self', [], 'DocCommenter')
  assert.equal((await remove(docPath(root))).statusCode, 204)
  assert.equal((await home('trash')).some(p => p.id === root), false)
})

test('Trash lists pages without excerpts, flags ones whose parent is gone, and a restored page escapes a stale purge', async t => {
  const { owner, read, send, remove, root, child } = await documentFixture(t)
  assert.equal((await remove(docPath(root))).statusCode, 204)
  const trashed = json<DriveResult>(await read(DOCS_PATH + '?view=trash', owner.cookie)).documents
  assert.equal(trashed.find(d => d.id === child)?.needsParentRestore, true)
  assert.ok(trashed.every(d => !d.excerpt))
  json(await send(docPath(root) + '/restore', {}))
  assert.equal((await remove(docPath(root) + '?purge=1')).statusCode, 404)
  assert.equal((await read(docPath(root), owner.cookie)).statusCode, 200)
})

test('purging a page deletes its attachments', async t => {
  const { app, db, owner, remove, root } = await documentFixture(t)
  const uploaded = json<UploadedAttachment>(await app.inject({
    method: 'POST', url: `${ATTACHMENTS_PATH}?documentId=${root}`,
    headers: { cookie: owner.cookie, 'content-type': 'text/plain', 'x-attachment-filename': 'notes.txt' }, payload: 'Notes',
  }), 201)
  assert.equal((await remove(docPath(root))).statusCode, 204)
  assert.equal((await remove(docPath(root) + '?purge=1')).statusCode, 204)
  assert.equal((await db.query('SELECT id FROM attachments WHERE id = $1', [uploaded.id])).rowCount, 0)
})
