import assert from 'node:assert/strict'
import test from 'node:test'
import { Y } from 'markora/collab'
import { loadRoomDocument, roomMarkdown } from '../backend/collab/markdown.ts'

test('room codec preserves formatting, tasks, media and attachment identity across a restart', () => {
  const path = '/api/attachments/00000000-0000-4000-8000-000000000001'
  const markdown = [
    '# Fieldwork',
    'A **bold** *italic* [link](https://example.org/field)',
    '- [x] Done',
    '![Map](' + path + ')',
    '[Log.pdf](' + path + '?download=1&shareRef=temporary)',
    '| Place | Time |\n| --- | --- |\n| Gate | Noon |',
  ].join('\n\n')
  const doc = loadRoomDocument(null, markdown)
  const restored = loadRoomDocument(Buffer.from(Y.encodeStateAsUpdate(doc)), 'older text')
  const text = roomMarkdown(restored)
  assert.equal(text, roomMarkdown(doc))
  for (const expected of ['# Fieldwork', '**bold**', '*italic*', '[link](https://example.org/field)', '[x] Done',
    '![Map](' + path + ')', '[Log.pdf](' + path + ')', 'Gate', 'Noon']) {
    assert.ok(text.includes(expected), text)
  }
  assert.doesNotMatch(text, /shareRef|download|older text/)
  doc.destroy()
  restored.destroy()
})

test('two loads of one seed merge once and deleting everything cannot resurrect the original', () => {
  const first = loadRoomDocument(null, 'Start')
  const other = loadRoomDocument(null, 'Start')
  Y.applyUpdate(other, Y.encodeStateAsUpdate(first))
  assert.equal(roomMarkdown(other), 'Start')
  other.getXmlFragment('prosemirror').delete(0, 1)
  const cleared = loadRoomDocument(Buffer.from(Y.encodeStateAsUpdate(other)), 'Start')
  assert.equal(roomMarkdown(cleared), '')
  first.destroy()
  other.destroy()
  cleared.destroy()
})

test('a stored room never broadcasts an out-of-band comment map', () => {
  const saved = loadRoomDocument(null, 'Approved document')
  saved.getMap('markora-comments').set('thread', { body: 'Removed reply' })
  const room = loadRoomDocument(Buffer.from(Y.encodeStateAsUpdate(saved)), '')
  const peer = new Y.Doc()
  Y.applyUpdate(peer, Y.encodeStateAsUpdate(room))
  assert.equal(peer.getMap('markora-comments').size, 0)
  assert.equal(roomMarkdown(peer), 'Approved document')
  peer.destroy()
  room.destroy()
  saved.destroy()
})
