import assert from 'node:assert/strict'
import { test } from 'node:test'
import { GATEWAY_PROVIDER_ID, connectionOf, read } from '../src/ai.mjs'

const key = { providerId: 'compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1', model: 'gpt-4o-mini', createdAt: 'x', updatedAt: 'y' }
const gatewayKey = { ...key, providerId: GATEWAY_PROVIDER_ID, baseUrl: 'https://old-gateway.example.com/v1', apiKey: 'vk-1', model: '' }
const gateway = { name: 'Gateway', url: 'https://gateway.example.com/v1/', models: ['model-a', 'model-b'] }

test('a stored key is the connection, without its dates', () => {
  assert.deepEqual(connectionOf(key, null), { providerId: 'compatible', baseUrl: 'https://api.openai.com/v1', apiKey: 'sk-1', model: 'gpt-4o-mini' })
  assert.equal(connectionOf(null, gateway), null)
})

test('a workspace gateway key reaches the gateway where it is now, with its first model by default', () => {
  assert.deepEqual(connectionOf(gatewayKey, gateway), { providerId: GATEWAY_PROVIDER_ID, baseUrl: 'https://gateway.example.com/v1', apiKey: 'vk-1', model: 'model-a' })
  assert.equal(connectionOf({ ...gatewayKey, model: 'model-b' }, gateway).model, 'model-b')
  // The server no longer offers a gateway: the key reaches nothing.
  assert.equal(connectionOf(gatewayKey, null), null)
})

/** Folio's AI API, in memory. */
function server({ session = { user: { username: 'ada' } }, keys = { status: 200, json: { key } }, config = { status: 200, json: { gateway } } } = {}) {
  const calls = []
  const api = async (method, path) => {
    calls.push(`${method} ${path}`)
    if (path === '/api/session') return { status: 200, json: session }
    if (path === '/api/ai/keys') return keys
    if (path === '/api/ai/config') return config
    return { status: 404, json: null }
  }
  return { calls, api }
}

test('the window reads the connection with its session, and the gateway’s settings only for a gateway key', async () => {
  const plain = server()
  assert.deepEqual(await read({ api: plain.api }), { connection: connectionOf(key, null) })
  assert.deepEqual(plain.calls, ['GET /api/session', 'GET /api/ai/keys'])
  const viaGateway = server({ keys: { status: 200, json: { key: gatewayKey } } })
  assert.equal((await read({ api: viaGateway.api })).connection.baseUrl, 'https://gateway.example.com/v1')
  assert.deepEqual(viaGateway.calls, ['GET /api/session', 'GET /api/ai/keys', 'GET /api/ai/config'])
})

test('none stored, or no AI allowed, is no connection; signed out or acting as someone leaves the native part’s alone', async () => {
  assert.deepEqual(await read({ api: server({ keys: { status: 200, json: { key: null } } }).api }), { connection: null })
  assert.deepEqual(await read({ api: server({ keys: { status: 403, json: { code: 'forbidden' } } }).api }), { connection: null })
  assert.equal(await read({ api: server({ session: { user: null } }).api }), null)
  assert.equal(await read({ api: server({ session: { user: { username: 'ada' }, impersonator: { name: 'Admin' } } }).api }), null)
  await assert.rejects(read({ api: server({ keys: { status: 500, json: null } }).api }), /500/)
})
