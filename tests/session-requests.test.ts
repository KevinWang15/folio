import assert from 'node:assert/strict'
import test from 'node:test'
import { SETTINGS_PATH } from '#shared/settings.ts'
import { frontendServer } from './frontend.ts'

for (const status of [200, 401]) {
  test(`a session change during JSON parsing discards a late HTTP ${status} response`, async t => {
    const vite = await frontendServer(t)
    const { api, endSession, isAbortError, onUnauthorized } = await vite.ssrLoadModule('/frontend/api.ts')
    const response = Response.json({ code: 'signInRequired' }, { status })
    const original = response.json.bind(response)
    t.mock.method(response, 'json', async () => {
      const data = await original()
      endSession()
      return data
    })
    t.mock.method(globalThis, 'fetch', async () => response)
    const unauthorized = t.mock.fn()
    t.after(onUnauthorized(unauthorized))
    await assert.rejects(api(SETTINGS_PATH), isAbortError)
    assert.equal(unauthorized.mock.callCount(), 0)
  })
}
