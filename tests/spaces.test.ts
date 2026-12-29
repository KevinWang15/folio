import assert from 'node:assert/strict'
import test from 'node:test'
import { SPACES_PATH, spacePath, type SpaceSummary } from '#shared/spaces.ts'
import { createTestHarness, documentFixture, json } from './helpers.ts'

test('a personal space is invisible to everyone else', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const linus = await harness.user('linus')
  const sam = await harness.user('sam')
  const personal = json<SpaceSummary>(await app.inject({ url: `${SPACES_PATH}/personal`, headers: { cookie: linus.cookie } }))
  assert.equal(personal.kind, 'personal')
  const { spaces } = json<{ spaces: SpaceSummary[] }>(await app.inject({ url: SPACES_PATH, headers: { cookie: sam.cookie } }))
  assert.equal(spaces.some(s => s.id === personal.id), false)
})

test('a space counts only the pages the viewer can read', async t => {
  const { reader, read, spaceId, bind, bindSpace } = await documentFixture(t)
  await bindSpace('SpaceViewer')
  const count = async () => json<SpaceSummary>(await read(spacePath(spaceId), reader.cookie)).docCount
  assert.equal(await count(), 0)
  await bind('self')
  assert.equal(await count(), 1)
})
