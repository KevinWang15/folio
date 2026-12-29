import assert from 'node:assert/strict'
import test from 'node:test'
import sharp from 'sharp'
import { GROUPS_PATH, groupAvatarPath, PEOPLE_PATH, type GroupView, type PersonLookupItem } from '#shared/access.ts'
import { AVATAR_ATTACHMENT_PATH, AVATAR_DIMENSION, type UploadAvatarResponse } from '#shared/attachments.ts'
import { SESSION_PATH, type Session } from '#shared/session.ts'
import { createTestHarness, json } from './helpers.ts'

const picture = () => sharp({ create: { width: 80, height: 60, channels: 4, background: { r: 79, g: 70, b: 229, alpha: 1 } } }).png().toBuffer()

test('a user avatar becomes a square WebP on the session until it is deleted', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('ada')
  const get = (url: string) => app.inject({ url, headers: { cookie } })
  const { avatar } = json<UploadAvatarResponse>(await app.inject({
    method: 'POST', url: AVATAR_ATTACHMENT_PATH, headers: { cookie, 'content-type': 'image/png', 'x-attachment-filename': 'me.png' }, payload: await picture(),
  }), 201)
  assert.match(avatar, /^\/api\/attachments\//)
  const image = await get(avatar)
  assert.equal(image.statusCode, 200)
  assert.equal(image.headers['cache-control'], 'private, max-age=86400, immutable')
  const { format, width, height } = await sharp(image.rawPayload).metadata()
  assert.deepEqual({ format, width, height }, { format: 'webp', width: AVATAR_DIMENSION, height: AVATAR_DIMENSION })
  assert.equal(json<Session>(await get(SESSION_PATH)).user?.avatar, avatar)
  assert.equal((await app.inject({ method: 'DELETE', url: AVATAR_ATTACHMENT_PATH, headers: { cookie } })).statusCode, 204)
  assert.equal(json<Session>(await get(SESSION_PATH)).user?.avatar, undefined)
  assert.equal((await get(avatar)).statusCode, 404)
})

test('a group avatar needs group.write, shows in groups and people, and goes with the group', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const admin = await harness.user('admin', { admin: true })
  const bob = await harness.user('bob')
  const headers = { cookie: admin.cookie }
  const group = json<GroupView>(await app.inject({ method: 'POST', url: GROUPS_PATH, headers, payload: { name: 'Design Systems', description: 'UI team' } }), 201)
  const upload = async (filename: string, cookie = admin.cookie) => app.inject({
    method: 'POST', url: groupAvatarPath(group.id), headers: { cookie, 'content-type': 'image/png', 'x-attachment-filename': filename }, payload: await picture(),
  })
  assert.equal((await upload('team.png', bob.cookie)).statusCode, 403)
  const { avatar } = json<UploadAvatarResponse>(await upload('team.png'), 201)
  const listed = async () => json<{ groups: GroupView[] }>(await app.inject({ url: GROUPS_PATH, headers })).groups.find(g => g.id === group.id)?.avatar
  assert.equal(await listed(), avatar)
  const people = json<{ items: PersonLookupItem[] }>(await app.inject({ url: `${PEOPLE_PATH}?q=Design`, headers })).items
  assert.equal(people.find(p => p.id === group.id)?.avatar, avatar)
  assert.equal((await app.inject({ method: 'DELETE', url: groupAvatarPath(group.id), headers })).statusCode, 204)
  assert.equal(await listed(), undefined)

  const again = json<UploadAvatarResponse>(await upload('team2.png'), 201).avatar
  assert.equal((await app.inject({ method: 'DELETE', url: `${GROUPS_PATH}/${group.id}`, headers })).statusCode, 204)
  assert.equal((await app.inject({ url: again, headers })).statusCode, 404)
})
