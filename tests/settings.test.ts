import assert from 'node:assert/strict'
import test from 'node:test'
import { SETTINGS_PATH } from '#shared/settings.ts'
import { createTestHarness, json } from './helpers.ts'

test('settings keep each preference on its own and accept only supported languages', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const { app } = harness.folio
  const { cookie } = await harness.user('alice')
  const update = (payload: Record<string, string>) => app.inject({ method: 'PATCH', url: SETTINGS_PATH, headers: { cookie }, payload })
  const read = async () => json(await app.inject({ url: SETTINGS_PATH, headers: { cookie } }))
  json(await update({ theme: 'dark' }))
  const settings = { theme: 'dark', sidebarCollapsed: false, editorWidth: 'normal', language: null }
  assert.deepEqual(await read(), settings)
  assert.equal((await update({ language: 'de' })).statusCode, 400)
  for (const language of ['zh-CN', 'ja', 'en', 'system']) {
    json(await update({ language }))
    json(await update({ theme: 'dark' }))
    assert.deepEqual(await read(), { ...settings, language })
  }
})
