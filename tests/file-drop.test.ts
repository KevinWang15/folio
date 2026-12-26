import assert from 'node:assert/strict'
import test from 'node:test'
import { dropError, readPageFile } from '../frontend/lib/fileDrop.ts'
import { ATTACHMENT_FILE_MAX_BYTES, ATTACHMENT_IMAGE_MAX_BYTES, ATTACHMENT_MAX_BYTES, ATTACHMENT_MAX_FILES } from '#shared/attachments.ts'

const note = new File(['# Title\n\nBody'], 'My notes.MARKDOWN', { type: 'text/markdown' })
const image = new File(['image'], 'image.png', { type: 'image/png' })
const binary = new File(['%PDF'], 'file.pdf', { type: 'application/pdf' })

test('drop validation rejects the entire batch for invalid files or count', () => {
  assert.match(dropError([], 'insert')!, /individual files/)
  assert.match(dropError([note, new File([], 'empty.txt')], 'import')!, /empty.txt/)
  assert.match(dropError([note, binary], 'import')!, /Markdown or text/)
  assert.match(dropError([image, note], 'attachment')!, /one file/)
  assert.match(dropError([image, image], 'cover')!, /one file/)
  assert.match(dropError([binary], 'cover')!, /cover image/)
  assert.equal(dropError([image], 'cover'), undefined)
  assert.equal(dropError([image, note, binary], 'insert'), undefined)
  assert.equal(dropError(Array(ATTACHMENT_MAX_FILES).fill(note), 'import'), undefined)
  assert.match(dropError(Array(ATTACHMENT_MAX_FILES + 1).fill(note), 'insert')!, /at once/)
})

test('drop limits match the editor, attachment panel, and image upload caps', () => {
  // Only metadata is needed. Avoid allocating a half-gigabyte test fixture.
  const atSize = (file: File, size: number) => Object.defineProperty(new File([], file.name, { type: file.type }), 'size', { value: size })
  assert.equal(dropError([atSize(binary, ATTACHMENT_FILE_MAX_BYTES)], 'insert'), undefined)
  assert.match(dropError([atSize(binary, ATTACHMENT_FILE_MAX_BYTES + 1)], 'insert')!, /Attachments panel/)
  assert.equal(dropError([atSize(binary, ATTACHMENT_MAX_BYTES)], 'attachment'), undefined)
  assert.match(dropError([atSize(binary, ATTACHMENT_MAX_BYTES + 1)], 'attachment')!, /500 MB/)
  for (const kind of ['cover', 'attachment', 'insert'] as const) {
    assert.equal(dropError([atSize(image, ATTACHMENT_IMAGE_MAX_BYTES)], kind), undefined)
    assert.match(dropError([atSize(image, ATTACHMENT_IMAGE_MAX_BYTES + 1)], kind)!, /10\.0 MB/)
  }
})

test('page import reads text and derives page titles only from the final extension', async () => {
  assert.deepEqual(await readPageFile(note), { title: 'My notes', markdown: '# Title\n\nBody' })
  assert.deepEqual(await readPageFile(new File(['你好'], '草稿.v2.txt')), { title: '草稿.v2', markdown: '你好' })
  assert.equal((await readPageFile(new File(['content'], '.md'))).title, 'Imported Document')
  await assert.rejects(readPageFile(new File(['\0'], 'bad.txt')), /text file/)
  await assert.rejects(readPageFile(new File(['a'.repeat(2_000_001)], 'large.md')), /character limit/)
})
