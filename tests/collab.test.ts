import assert from 'node:assert/strict'
import test from 'node:test'
import * as Y from 'yjs'
import { docPath, docVersionPath, docVersionsPath, type DocumentVersionSummary } from '#shared/documents.ts'
import { loadRoomDocument, roomMarkdown } from '../backend/collab/markdown.ts'
import { isAllowedRoomUpdate } from '../backend/collab/server.ts'
import { joinRoom, listen, type RoomClient } from './collab.ts'
import { documentFixture, json } from './helpers.ts'

test('Yjs validation permits suggestions only for suggesters and forbids comment maps for everyone', () => {
  const base = new Y.Doc()
  const paragraph = new Y.XmlElement('paragraph')
  const text = new Y.XmlText()
  text.insert(0, 'Hello world!')
  paragraph.insert(0, [text])
  base.getXmlFragment('prosemirror').insert(0, [paragraph])
  const suggester = { canSuggest: true, canWrite: false }
  const reader = { canSuggest: false, canWrite: false }
  /** An update made on a copy of the base document. */
  const change = (edit: (text: Y.XmlText, doc: Y.Doc) => void) => {
    const draft = new Y.Doc()
    Y.applyUpdate(draft, Y.encodeStateAsUpdate(base))
    const vector = Y.encodeStateVector(draft)
    edit((draft.getXmlFragment('prosemirror').get(0) as Y.XmlElement).get(0) as Y.XmlText, draft)
    const update = Y.encodeStateAsUpdate(draft, vector)
    draft.destroy()
    return update
  }

  const insertion = change(text => text.insert(6, 'brave ', { suggestion_insert: { id: 's1', authorName: 'Reviewer' } }))
  assert.equal(isAllowedRoomUpdate(base, insertion, suggester), true)
  assert.equal(isAllowedRoomUpdate(base, insertion, reader), false)
  const deletion = change(text => text.format(6, 5, { suggestion_delete: { id: 's2', authorName: 'Reviewer' } }))
  assert.equal(isAllowedRoomUpdate(base, deletion, suggester), true)

  // Overlapping marks from the real y-prosemirror binding include hashes.
  // A prefix that would not decode as the corresponding mark is insufficient.
  for (const [mark, allowed] of [['suggestion_insert--FwnSOlzm', true], ['suggestion_insert--unknown', false]] as const) {
    const update = change(text => {
      text.insert(6, 'new ', { [mark]: { id: 'insert' } })
      text.format(0, 5, { 'suggestion_delete--Zx31/ab=': { id: 'delete' } })
    })
    assert.equal(isAllowedRoomUpdate(base, update, suggester), allowed)
    assert.equal(isAllowedRoomUpdate(base, update, reader), false)
  }

  const comments = change((_text, doc) => doc.getMap('markora-comments').set('t_1', { id: 't_1', status: 'open' }))
  assert.equal(isAllowedRoomUpdate(base, comments, suggester), false)
  assert.equal(isAllowedRoomUpdate(base, comments, { canSuggest: true, canWrite: true }), false)
  assert.equal(isAllowedRoomUpdate(base, change(text => text.insert(0, 'HACKED ')), suggester), false, 'a suggester cannot edit text directly')

  Y.applyUpdate(base, insertion)
  const accepted = change(text => text.format(6, 6, { suggestion_insert: null }))
  assert.equal(isAllowedRoomUpdate(base, accepted, suggester), false, 'a suggester cannot accept a pending suggestion')
  base.destroy()
})

test('a room refuses sockets from other origins', async t => {
  const { harness, owner, root } = await documentFixture(t)
  const room = await listen(harness)
  await assert.rejects(joinRoom(t, room(root), owner.cookie, { origin: 'https://evil.example' }), /refused 403/)
})

test('edits reach every peer, and a reviewer\'s edits are dropped', { timeout: 20_000 }, async t => {
  const { harness, owner, reader, root, bind } = await documentFixture(t)
  await bind('self', [], 'DocReviewer')
  const room = await listen(harness)
  const editor = await joinRoom(t, room(root), owner.cookie)
  const reviewer = await joinRoom(t, room(root), reader.cookie)
  const settled = async (...clients: RoomClient[]) => {
    for (const client of clients) await client.roundTrip()
  }
  const content = (client: RoomClient) => client.doc.getXmlFragment('prosemirror').toString()

  const paragraph = new Y.XmlElement('paragraph')
  const text = new Y.XmlText()
  text.insert(0, 'Hello live CRDT')
  paragraph.insert(0, [text])
  editor.doc.getXmlFragment('prosemirror').insert(0, [paragraph])
  editor.send(Y.encodeStateAsUpdate(editor.doc))
  await settled(editor, reviewer)
  const committed = content(editor)
  assert.match(committed, /Hello live CRDT/)
  assert.equal(content(reviewer), committed)

  const rogue = new Y.Doc()
  Y.applyUpdate(rogue, Y.encodeStateAsUpdate(reviewer.doc))
  const rogueText = (rogue.getXmlFragment('prosemirror').get(0) as Y.XmlElement).get(0) as Y.XmlText
  rogueText.insert(0, 'Unauthorized ')
  reviewer.send(Y.encodeStateAsUpdate(rogue, Y.encodeStateVector(reviewer.doc)))
  rogue.destroy()
  await settled(reviewer, editor)
  assert.equal(content(editor), committed)
})

test('restoring a version closes the room for everyone with 4001', { timeout: 20_000 }, async t => {
  const { harness, owner, reader, root, bind, read, send } = await documentFixture(t)
  await bind('self', [], 'DocReviewer')
  json(await send(docVersionsPath(root), { label: 'Before' }), 201)
  const { versions } = json<{ versions: DocumentVersionSummary[] }>(await read(docVersionsPath(root), owner.cookie))
  const room = await listen(harness)
  const clients = [await joinRoom(t, room(root), owner.cookie), await joinRoom(t, room(root), reader.cookie)]
  json(await send(docVersionPath(root, versions.at(-1)!.id) + '/restore', {}))
  assert.deepEqual(await Promise.all(clients.map(client => client.closed)), [4001, 4001])
})

test('the room acknowledges the committed merge, preserves renames, and includes offline deletes', { timeout: 20_000 }, async t => {
  const { harness, db, root, bind, owner, reader, send, patch } = await documentFixture(t)
  await bind('self', [], 'DocEditor')
  const room = await listen(harness)
  const save = async (client: RoomClient, id: number, update: Uint8Array) => {
    client.send(update)
    await client.checkpoint(id)
  }
  const getRow = async () => (await db.query<{ markdown: string; title: string; word_count: number; yjs_state: Buffer }>(
    'SELECT markdown, title, word_count, yjs_state FROM documents WHERE id = $1', [root])).rows[0]!
  const one = await joinRoom(t, room(root), owner.cookie)
  const two = await joinRoom(t, room(root), reader.cookie)
  const title = 'Field notes'
  const renamed = two.event('title')
  json(await patch(docPath(root), { title }))
  assert.deepEqual(await renamed, { type: 'title', title })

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
  await Promise.all([save(one, 1, edit(text => text.insert(0, 'Spring '))), save(two, 1, edit(text => text.insert(text.length, ' report')))])
  const row = await getRow()
  assert.equal(row.title, title)
  assert.equal(row.markdown, 'Spring Fieldwork report')
  assert.equal(row.word_count, 3)
  const restored = loadRoomDocument(row.yjs_state, '')
  assert.equal(roomMarkdown(restored), row.markdown)
  restored.destroy()

  // A delete-only update changes no state-vector clock. It still needs an acknowledgement.
  const reconnected = await joinRoom(t, room(root), reader.cookie)
  await save(reconnected, 2, edit(text => text.delete(0, 5)))
  const merged = await getRow()
  assert.equal(merged.markdown, 'Spring work report')
  assert.equal(merged.title, title)
  const named = json<DocumentVersionSummary>(await send(docVersionsPath(root), { label: 'After reconnect' }), 201)
  const { rows: [version] } = await db.query('SELECT title, markdown, yjs_state FROM document_versions WHERE id = $1', [named.id])
  assert.equal(version.markdown, merged.markdown)
  assert.equal(version.title, title)
  assert.deepEqual(version.yjs_state, merged.yjs_state)

  // A failed save rolls back both representations and keeps the room dirty. The room retries and
  // acknowledges the original checkpoint once a save succeeds.
  await db.query(`CREATE FUNCTION fail_write() RETURNS trigger LANGUAGE plpgsql AS
    $$ BEGIN RAISE EXCEPTION 'simulated storage failure'; END $$;
    CREATE TRIGGER offline BEFORE UPDATE OF yjs_state ON documents
      FOR EACH ROW EXECUTE FUNCTION fail_write()`)
  const failed = one.event('save-error')
  const retried = save(one, 3, edit(text => text.insert(0, 'More ')))
  assert.deepEqual(await failed, { type: 'save-error', id: 3 })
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
    const firstSave = save(one, 4, edit(text => text.insert(0, 'Early ')))
    const { rows: [backend] } = await blocker.query('SELECT pg_backend_pid() AS id')
    const deadline = Date.now() + 5000
    while (true) {
      const waiting = await db.query(`SELECT 1 FROM pg_stat_activity
        WHERE datname = current_database() AND $1 = ANY(pg_blocking_pids(pid))`, [backend.id])
      if (waiting.rowCount) break
      assert.ok(Date.now() < deadline, 'expected a blocked room write')
      await new Promise(resolve => setTimeout(resolve, 30))
    }
    lastSave = save(two, 5, edit(text => text.insert(0, 'Late ')))
    await two.roundTrip()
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
