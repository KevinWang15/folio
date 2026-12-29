import assert from 'node:assert/strict'
import test, { type TestContext } from 'node:test'
import sharp from 'sharp'
import { ATTACHMENTS_PATH, attachmentMetaPath, type AttachmentMetadata, type UploadedAttachment } from '#shared/attachments.ts'
import { DOCS_PATH, docAttachmentsPath, docPath, docSharesPath, type CreatedShareLinkResponse, type DocumentDetail } from '#shared/documents.ts'
import { attachmentContentSecurityPolicy, attachmentContentTypeHeader, resolveAttachmentMimeType } from '../backend/attachments/mime.ts'
import { createTestHarness, json, openShare, privateSpace } from './helpers.ts'

/** An administrator with a page in a space Bob can't see. Requests are the administrator's unless they say otherwise. */
async function attachmentFixture(t: TestContext) {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const bob = await harness.user('bob')
  const space = await privateSpace(app, admin.cookie, 'Reports')
  const page = json<DocumentDetail>(await app.inject({
    method: 'POST', url: DOCS_PATH, headers: { cookie: admin.cookie }, payload: { spaceId: space.id, title: 'Quarterly Demo', markdown: '# Quarterly Demo' },
  }), 201)
  const upload = (payload: Buffer | string, type: string, filename: string, { url = `${ATTACHMENTS_PATH}?documentId=${page.id}`, cookie = admin.cookie } = {}) =>
    app.inject({ method: 'POST', url, headers: { cookie, 'content-type': type, 'x-attachment-filename': filename }, payload })
  const get = (url: string, { cookie = admin.cookie, ...headers }: Record<string, string> = {}) => app.inject({ url, headers: { cookie, ...headers } })
  const remove = (url: string, cookie = admin.cookie) => app.inject({ method: 'DELETE', url, headers: { cookie } })
  return { harness, app, admin, bob, page, upload, get, remove }
}

/** A valid 1×1 transparent PNG. */
const PNG_1X1 = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
const htmlReport = '<!doctype html><html><body><h1 id="out">Hi</h1><script>document.getElementById("out").textContent="Interactive OK"</script></body></html>'
const picture = () => sharp({ create: { width: 80, height: 60, channels: 4, background: { r: 79, g: 70, b: 229, alpha: 1 } } }).png().toBuffer()

test('attachment MIME resolution and per-MIME sandbox CSP', () => {
  assert.equal(resolveAttachmentMimeType('application/octet-stream', 'report.html'), 'text/html')
  assert.equal(resolveAttachmentMimeType('', 'chart.svg'), 'image/svg+xml')
  assert.equal(resolveAttachmentMimeType('application/octet-stream', 'spec.pdf'), 'application/pdf')
  assert.equal(resolveAttachmentMimeType('application/octet-stream', 'demo.mp4'), 'video/mp4')
  assert.equal(resolveAttachmentMimeType('application/octet-stream', 'notes.md'), 'text/markdown')
  assert.equal(resolveAttachmentMimeType('text/html; charset=utf-8', 'index.html'), 'text/html')

  assert.equal(attachmentContentTypeHeader('text/html'), 'text/html; charset=utf-8')
  assert.equal(attachmentContentTypeHeader('application/json'), 'application/json; charset=utf-8')
  assert.equal(attachmentContentTypeHeader('application/pdf'), 'application/pdf')

  // Interactive HTML & SVG must run in an opaque origin (sandbox WITHOUT allow-same-origin) with scripts allowed.
  const htmlCsp = attachmentContentSecurityPolicy('text/html')
  assert.match(htmlCsp, /\bsandbox\b/)
  assert.match(htmlCsp, /\ballow-scripts\b/)
  assert.doesNotMatch(htmlCsp, /\ballow-same-origin\b/)
  assert.equal(attachmentContentSecurityPolicy('image/svg+xml'), htmlCsp)

  // PDF must omit `sandbox` so Chromium/Firefox built-in PDF viewers render inline cleanly.
  const pdfCsp = attachmentContentSecurityPolicy('application/pdf')
  assert.doesNotMatch(pdfCsp, /\bsandbox\b/)
  assert.match(pdfCsp, /object-src/)

  // Other types stay locked down.
  const pngCsp = attachmentContentSecurityPolicy('image/png')
  assert.match(pngCsp, /default-src 'none'/)
  assert.match(pngCsp, /\bsandbox\b/)
  assert.doesNotMatch(pngCsp, /\ballow-scripts\b/)
})

test('a file upload names its page, and avatars have routes of their own', async t => {
  const { page, upload } = await attachmentFixture(t)
  for (const query of ['', '?kind=file', '?kind=avatar', `?documentId=${page.id}&kind=avatar`]) {
    assert.equal((await upload('Orphan', 'text/plain', 'orphan.txt', { url: ATTACHMENTS_PATH + query })).statusCode, 400, query)
  }
})

test('only people who can edit a page upload to it, and only its readers download', async t => {
  const { bob, upload, get } = await attachmentFixture(t)
  assert.equal((await upload(PNG_1X1, 'image/png', 'intrude.png', { cookie: bob.cookie })).statusCode, 404)
  const { url } = json<UploadedAttachment>(await upload(PNG_1X1, 'image/png', 'blueprint.png'), 201)
  assert.equal((await get(url, { cookie: '' })).statusCode, 404)
  assert.equal((await get(url, { cookie: bob.cookie })).statusCode, 404)
  assert.equal((await get(url)).statusCode, 200)
})

test('an HTML report opens inline in a sandbox that runs its scripts, with ETag, download and metadata', async t => {
  const { bob, upload, get } = await attachmentFixture(t)
  const report = json<UploadedAttachment>(await upload(htmlReport, 'text/html', encodeURIComponent('季度报告 report.html')), 201)
  assert.equal(report.kind, 'file')
  assert.equal(report.mimeType, 'text/html')
  assert.equal((await get(report.url, { cookie: bob.cookie })).statusCode, 404)
  assert.equal((await get(attachmentMetaPath(report.id), { cookie: bob.cookie })).statusCode, 404)

  // The report may read query parameters of its own.
  const opened = await get(`${report.url}?page=charts&theme=dark`)
  assert.equal(opened.statusCode, 200)
  assert.equal(opened.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(opened.headers['cache-control'], 'private, no-cache')
  assert.match(String(opened.headers['content-disposition']), /^inline;/)
  assert.match(String(opened.headers['content-disposition']), /filename\*=UTF-8''/)
  assert.equal(opened.headers['content-security-policy'], attachmentContentSecurityPolicy('text/html'))
  assert.ok(opened.headers.etag)
  assert.equal(opened.body, htmlReport)

  const cached = await get(report.url, { 'if-none-match': String(opened.headers.etag) })
  assert.equal(cached.statusCode, 304)
  assert.equal(cached.headers['content-security-policy'], attachmentContentSecurityPolicy('text/html'))
  assert.match(String((await get(`${report.url}?download=1`)).headers['content-disposition']), /^attachment;/)
  const meta = json<AttachmentMetadata>(await get(attachmentMetaPath(report.id)))
  assert.equal(meta.filename, '季度报告 report.html')
  assert.equal(meta.mimeType, 'text/html')
  assert.equal(meta.sizeBytes, Buffer.byteLength(htmlReport))
  assert.equal(meta.downloadUrl, `${report.url}?download=1`)
})

test('a share link opens the page\'s attachments, their metadata and byte ranges', async t => {
  const { app, admin, page, upload, get } = await attachmentFixture(t)
  const report = json<UploadedAttachment>(await upload(htmlReport, 'text/html', 'report.html'), 201)
  const { token } = json<CreatedShareLinkResponse>(await app.inject({
    method: 'POST', url: docSharesPath(page.id), headers: { cookie: admin.cookie }, payload: { role: 'viewer', accessScope: 'anyone' },
  }), 201)
  const { cookie, ref } = await openShare(app, token)
  assert.equal((await get(`${attachmentMetaPath(report.id)}?shareRef=${ref}`, { cookie })).statusCode, 200)
  assert.equal((await get(`${report.url}?shareRef=${ref}&tab=summary`, { cookie })).statusCode, 200)
  const range = await get(`${report.url}?shareRef=${ref}`, { cookie, range: 'bytes=0-7' })
  assert.equal(range.statusCode, 206)
  assert.equal(range.headers['content-range'], `bytes 0-7/${Buffer.byteLength(htmlReport)}`)
  assert.equal(range.rawPayload.byteLength, 8)
})

test('SVG is a file in an opaque-origin sandbox, PDF opens inline without one, and a fake image is refused', async t => {
  const { page, upload, get } = await attachmentFixture(t)
  const svg = json<UploadedAttachment>(await upload('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>', 'image/svg+xml', 'diagram.svg'), 201)
  assert.equal(svg.kind, 'file')
  assert.equal(svg.mimeType, 'image/svg+xml')
  const drawing = await get(svg.url)
  assert.equal(drawing.statusCode, 200)
  assert.doesNotMatch(String(drawing.headers['content-security-policy']), /\ballow-same-origin\b/)

  const pdf = json<UploadedAttachment>(await upload('%PDF-1.4\n%fake\n', 'application/pdf', 'spec.pdf'), 201)
  const opened = await get(pdf.url)
  assert.equal(opened.statusCode, 200)
  assert.match(String(opened.headers['content-disposition']), /^inline;/)
  assert.doesNotMatch(String(opened.headers['content-security-policy']), /\bsandbox\b/)

  const fake = await upload('not-a-real-png-at-all', 'image/png', 'fake.png', { url: `${ATTACHMENTS_PATH}?kind=image&documentId=${page.id}` })
  assert.equal(fake.statusCode, 415)
})

test('a video is kind video and serves byte ranges', async t => {
  const { upload, get } = await attachmentFixture(t)
  const bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4, 5, 6, 7, 8])
  const video = json<UploadedAttachment>(await upload(bytes, 'video/mp4', 'walkthrough.mp4'), 201)
  assert.equal(video.kind, 'video')
  const partial = await get(video.url, { range: 'bytes=0-11' })
  assert.equal(partial.statusCode, 206)
  assert.equal(partial.headers['content-range'], `bytes 0-11/${bytes.byteLength}`)
  assert.equal((await get(video.url, { range: 'bytes=999-1000' })).statusCode, 416)
})

test('a page\'s attachments are listed and deleted only by people who may', async t => {
  const { app, admin, bob, page, upload, get, remove } = await attachmentFixture(t)
  const kept = json<UploadedAttachment>(await upload('Kept', 'text/plain', 'kept.txt'), 201)
  const doomed = json<UploadedAttachment>(await upload('Doomed', 'text/plain', 'doomed.txt'), 201)
  const listed = json<{ attachments: AttachmentMetadata[] }>(await get(docAttachmentsPath(page.id))).attachments
  assert.deepEqual(listed.map(a => a.id).sort(), [kept.id, doomed.id].sort())
  assert.equal((await get(docAttachmentsPath(page.id), { cookie: bob.cookie })).statusCode, 404)
  const { token } = json<CreatedShareLinkResponse>(await app.inject({
    method: 'POST', url: docSharesPath(page.id), headers: { cookie: admin.cookie }, payload: { role: 'viewer', accessScope: 'anyone' },
  }), 201)
  const viewer = await openShare(app, token)
  assert.equal((await remove(doomed.url, bob.cookie)).statusCode, 404)
  assert.equal((await remove(`${doomed.url}?shareRef=${viewer.ref}`, viewer.cookie)).statusCode, 403)
  assert.equal((await remove(doomed.url)).statusCode, 204)
  assert.equal((await get(doomed.url)).statusCode, 404)
})

test('deleting the image a page uses as its cover clears the cover', async t => {
  const { app, admin, page, upload, get, remove } = await attachmentFixture(t)
  const cover = json<UploadedAttachment>(await upload(await picture(), 'image/png', 'cover.png', { url: `${ATTACHMENTS_PATH}?kind=image&documentId=${page.id}` }), 201)
  json(await app.inject({ method: 'PATCH', url: docPath(page.id), headers: { cookie: admin.cookie }, payload: { coverUrl: cover.url } }))
  assert.equal((await remove(cover.url)).statusCode, 204)
  assert.equal(json<DocumentDetail>(await get(docPath(page.id))).coverUrl, null)
})
