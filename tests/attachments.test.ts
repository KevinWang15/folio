import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { GROUPS_PATH, groupAvatarPath, ORG_PATH, PEOPLE_PATH, type GroupView, type OrgTreeView, type PersonLookupItem } from '#shared/access.ts'
import {
  ATTACHMENTS_PATH,
  AVATAR_ATTACHMENT_PATH,
  AVATAR_DIMENSION,
  attachmentMetaPath,
  type AttachmentMetadata,
  type UploadAvatarResponse,
  type UploadedAttachment,
} from '#shared/attachments.ts'
import { DOCS_PATH, docAttachmentsPath, docPath, docSharesPath, type CreatedShareLinkResponse, type DocumentDetail } from '#shared/documents.ts'
import { PASSWORD_SESSION_PATH, SESSION_PATH, type Session } from '#shared/session.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { ADMINISTRATOR, bindSystemRole } from '../backend/access/roles.ts'
import { attachmentContentSecurityPolicy, attachmentContentTypeHeader, resolveAttachmentMimeType } from '../backend/attachments/mime.ts'
import { createAccounts } from '../backend/auth/accounts.ts'
import { transaction } from '../backend/db.ts'
import { createTestHarness, extractSessionCookie, openShare } from './helpers.ts'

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

  const svgCsp = attachmentContentSecurityPolicy('image/svg+xml')
  assert.equal(svgCsp, htmlCsp)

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

test('attachments end-to-end: interactive HTML sandbox, inline PDF, raster validation, ETag/Range, meta, doc listing, and user/group sharp WebP avatars', async t => {
  const harness = await createTestHarness({ site: 'http://127.0.0.1:3000' })
  t.after(() => harness.close())

  const { db, folio } = harness
  const { app } = folio
  const accounts = createAccounts(db)

  const admin = await accounts.setPassword({ username: 'admin', password: 'Password123!', name: 'Ada Admin' })
  await accounts.setPassword({ username: 'bob', password: 'Password123!', name: 'Bob Viewer' })

  await transaction(db, async client => {
    for (const grant of ADMINISTRATOR) {
      await bindSystemRole(client, { type: 'user', id: admin.id }, grant.role, grant.place)
    }
  })

  const login = async (username: string) => {
    const res = await app.inject({
      method: 'POST',
      url: PASSWORD_SESSION_PATH,
      payload: { username, password: 'Password123!' },
    })
    assert.equal(res.statusCode, 200)
    return extractSessionCookie(res.headers)
  }

  const adminCookie = await login('admin')
  const bobCookie = await login('bob')

  const orgTree = (await app.inject({
    method: 'GET',
    url: ORG_PATH,
    headers: { cookie: adminCookie },
  })).json<OrgTreeView>()

  const privateOrg = (await app.inject({
    method: 'POST',
    url: `${ORG_PATH}/nodes`,
    headers: { cookie: adminCookie },
    payload: { parentId: orgTree.rootId, name: 'PrivateReportsOrg' },
  })).json<OrgTreeView>().nodes.find(n => n.name === 'PrivateReportsOrg')!

  const space = (await app.inject({
    method: 'POST',
    url: SPACES_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Reports', orgNodeId: privateOrg.id },
  })).json<SpaceSummary>()

  const doc = (await app.inject({
    method: 'POST',
    url: DOCS_PATH,
    headers: { cookie: adminCookie },
    payload: { spaceId: space.id, title: 'Quarterly Demo', markdown: '# Quarterly Demo' },
  })).json<DocumentDetail>()

  // 1. Upload an interactive HTML report with embedded JS & open it directly inline with sandbox CSP + custom query params
  const htmlDoc = '<!doctype html><html><body><h1 id="out">Hi</h1><script>document.getElementById("out").textContent="Interactive OK"</script></body></html>'
  const htmlUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${doc.id}`,
    headers: {
      cookie: adminCookie,
      'content-type': 'text/html',
      'x-attachment-filename': encodeURIComponent('季度报告 report.html'),
    },
    payload: Buffer.from(htmlDoc, 'utf8'),
  })
  assert.equal(htmlUpload.statusCode, 201, htmlUpload.body)
  const htmlAtt = htmlUpload.json<UploadedAttachment>()
  assert.equal(htmlAtt.kind, 'file')
  assert.equal(htmlAtt.mimeType, 'text/html')

  // Unauthorized Bob gets 404 on both content and /meta
  assert.equal((await app.inject({ method: 'GET', url: htmlAtt.url, headers: { cookie: bobCookie } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'GET', url: attachmentMetaPath(htmlAtt.id), headers: { cookie: bobCookie } })).statusCode, 404)

  // Authorized admin opens inline with arbitrary extra query params (`?page=charts`) -> 200 inline + sandbox allow-scripts (NO allow-same-origin)
  const htmlGet = await app.inject({
    method: 'GET',
    url: `${htmlAtt.url}?page=charts&theme=dark`,
    headers: { cookie: adminCookie },
  })
  assert.equal(htmlGet.statusCode, 200)
  assert.equal(htmlGet.headers['content-type'], 'text/html; charset=utf-8')
  assert.equal(htmlGet.headers['cache-control'], 'private, no-cache')
  assert.match(String(htmlGet.headers['content-disposition']), /^inline;/)
  assert.match(String(htmlGet.headers['content-disposition']), /filename\*=UTF-8''/)
  assert.match(String(htmlGet.headers['content-security-policy']), /\bsandbox\b/)
  assert.match(String(htmlGet.headers['content-security-policy']), /\ballow-scripts\b/)
  assert.doesNotMatch(String(htmlGet.headers['content-security-policy']), /\ballow-same-origin\b/)
  assert.ok(htmlGet.headers.etag)
  assert.equal(htmlGet.body, htmlDoc)

  // ETag conditional request returns 304 Not Modified with same CSP
  const html304 = await app.inject({
    method: 'GET',
    url: htmlAtt.url,
    headers: { cookie: adminCookie, 'if-none-match': String(htmlGet.headers.etag) },
  })
  assert.equal(html304.statusCode, 304)
  assert.match(String(html304.headers['content-security-policy']), /\ballow-scripts\b/)

  // ?download=1 switches to Content-Disposition: attachment
  const htmlDl = await app.inject({
    method: 'GET',
    url: `${htmlAtt.url}?download=1`,
    headers: { cookie: adminCookie },
  })
  assert.equal(htmlDl.statusCode, 200)
  assert.match(String(htmlDl.headers['content-disposition']), /^attachment;/)

  // /meta returns accurate immutable metadata
  const metaRes = await app.inject({
    method: 'GET',
    url: attachmentMetaPath(htmlAtt.id),
    headers: { cookie: adminCookie },
  })
  assert.equal(metaRes.statusCode, 200)
  const meta = metaRes.json<AttachmentMetadata>()
  assert.equal(meta.filename, '季度报告 report.html')
  assert.equal(meta.mimeType, 'text/html')
  assert.equal(meta.sizeBytes, Buffer.byteLength(htmlDoc))
  assert.equal(meta.downloadUrl, `${htmlAtt.url}?download=1`)

  // Share link grants anonymous viewer read access to /meta and interactive HTML (with extra query params preserved)
  const share = (await app.inject({
    method: 'POST',
    url: docSharesPath(doc.id),
    headers: { cookie: adminCookie },
    payload: { role: 'viewer', accessScope: 'anyone' },
  })).json<CreatedShareLinkResponse>()
  const session = await openShare(app, share.token)
  assert.equal((await app.inject({ method: 'GET', url: `${attachmentMetaPath(htmlAtt.id)}?shareRef=${session.ref}`, headers: { cookie: session.cookie } })).statusCode, 200)
  assert.equal((await app.inject({ method: 'GET', url: `${htmlAtt.url}?shareRef=${session.ref}&tab=summary`, headers: { cookie: session.cookie } })).statusCode, 200)

  // 2. SVG is stored as kind='file' (never raster image) and served in opaque-origin sandbox
  const svgUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${doc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'image/svg+xml', 'x-attachment-filename': 'diagram.svg' },
    payload: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"></svg>'),
  })
  assert.equal(svgUpload.statusCode, 201)
  const svgAtt = svgUpload.json<UploadedAttachment>()
  assert.equal(svgAtt.kind, 'file')
  assert.equal(svgAtt.mimeType, 'image/svg+xml')
  const svgGet = await app.inject({ method: 'GET', url: svgAtt.url, headers: { cookie: adminCookie } })
  assert.equal(svgGet.statusCode, 200)
  assert.doesNotMatch(String(svgGet.headers['content-security-policy']), /\ballow-same-origin\b/)

  // 3. PDF served inline without `sandbox` so browser PDF viewer works
  const pdfUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${doc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'application/pdf', 'x-attachment-filename': 'spec.pdf' },
    payload: Buffer.from('%PDF-1.4\n%fake\n'),
  })
  assert.equal(pdfUpload.statusCode, 201)
  const pdfGet = await app.inject({ method: 'GET', url: pdfUpload.json<UploadedAttachment>().url, headers: { cookie: adminCookie } })
  assert.equal(pdfGet.statusCode, 200)
  assert.match(String(pdfGet.headers['content-disposition']), /^inline;/)
  assert.doesNotMatch(String(pdfGet.headers['content-security-policy']), /\bsandbox\b/)

  // 4. Spoofed / corrupted raster image rejected with 415 by sharp verification
  const spoofedPng = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?kind=image&documentId=${doc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'fake.png' },
    payload: Buffer.from('not-a-real-png-at-all'),
  })
  assert.equal(spoofedPng.statusCode, 415)

  // 5. Playable video upload sets kind='video' and serves HTTP 206 byte ranges
  const mp4Bytes = Buffer.from([0x00, 0x00, 0x00, 0x18, 0x66, 0x74, 0x79, 0x70, 0x69, 0x73, 0x6f, 0x6d, 1, 2, 3, 4, 5, 6, 7, 8])
  const videoUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?documentId=${doc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'video/mp4', 'x-attachment-filename': 'walkthrough.mp4' },
    payload: mp4Bytes,
  })
  assert.equal(videoUpload.statusCode, 201)
  const videoAtt = videoUpload.json<UploadedAttachment>()
  assert.equal(videoAtt.kind, 'video')
  const range206 = await app.inject({
    method: 'GET',
    url: videoAtt.url,
    headers: { cookie: adminCookie, range: 'bytes=0-11' },
  })
  assert.equal(range206.statusCode, 206)
  assert.equal(range206.headers['content-range'], `bytes 0-11/${mp4Bytes.byteLength}`)
  const range416 = await app.inject({
    method: 'GET',
    url: videoAtt.url,
    headers: { cookie: adminCookie, range: 'bytes=999-1000' },
  })
  assert.equal(range416.statusCode, 416)

  // 6. Document attachments listing & deletion respect RBAC (outsiders get 404, read-only share viewers get 403)
  const listRes = await app.inject({ method: 'GET', url: docAttachmentsPath(doc.id), headers: { cookie: adminCookie } })
  assert.equal(listRes.statusCode, 200)
  assert.equal(listRes.json<{ attachments: AttachmentMetadata[] }>().attachments.length, 4)
  assert.equal((await app.inject({ method: 'GET', url: docAttachmentsPath(doc.id), headers: { cookie: bobCookie } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'DELETE', url: svgAtt.url, headers: { cookie: bobCookie } })).statusCode, 404)
  assert.equal((await app.inject({ method: 'DELETE', url: `${svgAtt.url}?shareRef=${session.ref}`, headers: { cookie: session.cookie } })).statusCode, 403)
  assert.equal((await app.inject({ method: 'DELETE', url: svgAtt.url, headers: { cookie: adminCookie } })).statusCode, 204)
  assert.equal((await app.inject({ method: 'GET', url: svgAtt.url, headers: { cookie: adminCookie } })).statusCode, 404)

  // 7. User avatar upload -> sharp normalizes to 512x512 WebP, updates session, replaces cleanly, and DELETE clears it
  const samplePng = await sharp({
    create: { width: 80, height: 60, channels: 4, background: { r: 79, g: 70, b: 229, alpha: 1 } },
  }).png().toBuffer()

  // Deleting an attachment used as document cover_url clears cover_url atomically
  const coverUpload = await app.inject({
    method: 'POST',
    url: `${ATTACHMENTS_PATH}?kind=image&documentId=${doc.id}`,
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'cover.png' },
    payload: samplePng,
  })
  assert.equal(coverUpload.statusCode, 201)
  const coverAtt = coverUpload.json<UploadedAttachment>()
  assert.equal(
    (await app.inject({ method: 'PATCH', url: docPath(doc.id), headers: { cookie: adminCookie }, payload: { coverUrl: coverAtt.url } })).statusCode,
    200,
  )
  assert.equal((await app.inject({ method: 'DELETE', url: coverAtt.url, headers: { cookie: adminCookie } })).statusCode, 204)
  const docAfterCoverDelete = (await app.inject({ method: 'GET', url: docPath(doc.id), headers: { cookie: adminCookie } })).json<DocumentDetail>()
  assert.equal(docAfterCoverDelete.coverUrl, null)

  const userAvatarRes = await app.inject({
    method: 'POST',
    url: AVATAR_ATTACHMENT_PATH,
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'me.png' },
    payload: samplePng,
  })
  assert.equal(userAvatarRes.statusCode, 201, userAvatarRes.body)
  const { avatar: avatar1 } = userAvatarRes.json<UploadAvatarResponse>()
  assert.match(avatar1, /^\/api\/attachments\//)

  const avatarRes = await app.inject({ method: 'GET', url: avatar1, headers: { cookie: adminCookie } })
  assert.equal(avatarRes.statusCode, 200)
  assert.equal(avatarRes.headers['cache-control'], 'private, max-age=86400, immutable')
  const avatarBytes = avatarRes.rawPayload
  const avatarMeta = await sharp(avatarBytes).metadata()
  assert.equal(avatarMeta.format, 'webp')
  assert.equal(avatarMeta.width, AVATAR_DIMENSION)
  assert.equal(avatarMeta.height, AVATAR_DIMENSION)

  const sessionWithAvatar = (await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: adminCookie } })).json<Session>()
  assert.equal(sessionWithAvatar.user?.avatar, avatar1)

  assert.equal((await app.inject({ method: 'DELETE', url: AVATAR_ATTACHMENT_PATH, headers: { cookie: adminCookie } })).statusCode, 204)
  const sessionAfterDelete = (await app.inject({ method: 'GET', url: SESSION_PATH, headers: { cookie: adminCookie } })).json<Session>()
  assert.equal(sessionAfterDelete.user?.avatar, undefined)
  assert.equal((await app.inject({ method: 'GET', url: avatar1, headers: { cookie: adminCookie } })).statusCode, 404)

  // 8. Group avatar upload -> requires group.write, normalizes to 512x512 WebP, appears on GET /groups & /people, DELETE clears it
  const group = (await app.inject({
    method: 'POST',
    url: GROUPS_PATH,
    headers: { cookie: adminCookie },
    payload: { name: 'Design Systems', description: 'UI team' },
  })).json<GroupView>()

  assert.equal(
    (await app.inject({
      method: 'POST',
      url: groupAvatarPath(group.id),
      headers: { cookie: bobCookie, 'content-type': 'image/png' },
      payload: samplePng,
    })).statusCode,
    403,
  )

  const groupAvatarRes = await app.inject({
    method: 'POST',
    url: groupAvatarPath(group.id),
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'team.png' },
    payload: samplePng,
  })
  assert.equal(groupAvatarRes.statusCode, 201, groupAvatarRes.body)
  const { avatar: groupAvatarUrl } = groupAvatarRes.json<UploadAvatarResponse>()

  const groupsAfter = (await app.inject({ method: 'GET', url: GROUPS_PATH, headers: { cookie: adminCookie } })).json<{ groups: GroupView[] }>().groups
  assert.equal(groupsAfter.find(g => g.id === group.id)?.avatar, groupAvatarUrl)

  const peopleAfter = (await app.inject({ method: 'GET', url: `${PEOPLE_PATH}?q=Design`, headers: { cookie: adminCookie } })).json<{ items: PersonLookupItem[] }>().items
  assert.equal(peopleAfter.find(p => p.id === group.id)?.avatar, groupAvatarUrl)

  assert.equal((await app.inject({ method: 'DELETE', url: groupAvatarPath(group.id), headers: { cookie: adminCookie } })).statusCode, 204)
  const groupsCleared = (await app.inject({ method: 'GET', url: GROUPS_PATH, headers: { cookie: adminCookie } })).json<{ groups: GroupView[] }>().groups
  assert.equal(groupsCleared.find(g => g.id === group.id)?.avatar, undefined)

  // Deleting a group also cleans up its avatar attachment
  const groupAvatar2 = (await app.inject({
    method: 'POST',
    url: groupAvatarPath(group.id),
    headers: { cookie: adminCookie, 'content-type': 'image/png', 'x-attachment-filename': 'team2.png' },
    payload: samplePng,
  })).json<UploadAvatarResponse>().avatar
  assert.equal((await app.inject({ method: 'DELETE', url: `${GROUPS_PATH}/${group.id}`, headers: { cookie: adminCookie } })).statusCode, 204)
  assert.equal((await app.inject({ method: 'GET', url: groupAvatar2, headers: { cookie: adminCookie } })).statusCode, 404)
})
