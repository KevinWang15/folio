import assert from 'node:assert/strict'
import test from 'node:test'
import { compatibleModel } from '../frontend/assistant/openai.ts'
import { findModel, formatKeyProblem, listedModels, validateEndpointUrl } from '../frontend/assistant/probe.ts'

const baseUrl = 'https://example.invalid/v1'
const apiKey = 'test-key-do-not-display'

test('both discovery and connection reject insecure or invalid URLs before sending a key', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({}))
  for (const url of ['', 'not a URL', 'http://example.invalid/v1', 'https://user:pass@example.invalid/', 'file:///tmp']) {
    const message = validateEndpointUrl(url)
    assert.ok(message)
    const failure = { problem: 'invalidEndpoint', message }
    assert.deepEqual(await listedModels(url, apiKey), failure)
    assert.deepEqual(await findModel({ baseUrl: url, apiKey, preferredModels: ['chat'] }), failure)
  }
  assert.equal(request.mock.callCount(), 0)
  for (const host of ['localhost', '127.0.0.1', '[::1]']) {
    assert.equal(validateEndpointUrl(`http://${host}:8080/v1`), undefined)
  }
})

test('model discovery accepts local endpoints, filters non-chat models and preserves ordering', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
    data: [null, { id: 'org/chat' }, { id: 'embedding' }, { id: ' local ' }, { id: 'local' }, { id: 'other' }],
  }))
  assert.deepEqual(await listedModels('http://localhost:8000/v1/', ''), { models: ['local', 'other', 'org/chat'] })
  assert.equal(request.mock.calls[0].arguments[0], 'http://localhost:8000/v1/models')
  assert.deepEqual(request.mock.calls[0].arguments[1]?.headers, {})
})

test('discovery preserves HTTP failures and redacts keys from provider messages', async t => {
  const expected = [[401, 'rejected'], [402, 'budget'], [429, 'rateLimited'], [503, 'status']] as const
  for (const [status, problem] of expected) {
    const request = t.mock.method(globalThis, 'fetch', async () => Response.json({
      error: { message: `Check ${apiKey} and ${apiKey}` }, data: [{ id: 'ignored' }],
    }, { status }))
    const failure = await listedModels(baseUrl, apiKey)
    assert.ok('problem' in failure)
    assert.equal(failure.problem, problem)
    assert.equal(failure.detail, 'Check [redacted] and [redacted]')
    assert.equal(formatKeyProblem(failure, 'example.invalid').includes(apiKey), false)
    request.mock.restore()
  }
})

test('missing model lists, malformed success and non-JSON errors are distinct', async t => {
  const responses = [
    Response.json({ data: [] }),
    Response.json({ data: [{ id: 'tts' }] }),
    Response.json({ data: [null, { id: 2 }] }),
    Response.json({}),
    new Response('not JSON'),
    new Response('<html>Bad gateway</html>', { status: 502 }),
  ]
  t.mock.method(globalThis, 'fetch', async () => responses.shift()!)
  for (const problem of ['emptyList', 'emptyList', 'unreadable', 'unreadable', 'unreadable']) {
    assert.deepEqual(await listedModels(baseUrl, apiKey), { problem })
  }
  const failure = await findModel({ baseUrl, apiKey })
  assert.ok('problem' in failure)
  assert.equal(formatKeyProblem(failure, 'example.invalid'), 'example.invalid returned HTTP 502.')
})

test('model discovery distinguishes timeouts from network failures without leaking fetch errors', async t => {
  const request = t.mock.method(globalThis, 'fetch', async () => { throw new TypeError(apiKey) })
  assert.deepEqual(await listedModels(baseUrl, apiKey), { problem: 'unreachable' })
  const signal = AbortSignal.abort(new DOMException('timeout', 'TimeoutError'))
  assert.deepEqual(await listedModels(baseUrl, apiKey, signal), { problem: 'timeout' })
  assert.equal(request.mock.callCount(), 1)
})

test('connection falls back once per model and retains the original error if listing is unsupported', async t => {
  const responses = [
    Response.json({ type: 'model_blocked' }, { status: 403 }),
    Response.json({ data: [{ id: 'first' }, { id: 'second' }] }),
    Response.json({ choices: [{}] }),
    Response.json({ message: 'Unavailable model' }, { status: 400 }),
    new Response(null, { status: 404 }),
  ]
  const request = t.mock.method(globalThis, 'fetch', async () => responses.shift()!)
  const options = { baseUrl, apiKey, preferredModels: ['first'] }
  assert.deepEqual(await findModel(options), { model: 'second' })
  assert.deepEqual(request.mock.calls.map(call => call.arguments[1]?.method), ['POST', 'GET', 'POST'])
  assert.deepEqual(await findModel(options), { problem: 'status', status: 400, detail: 'Unavailable model' })
})

test('probe and SDK agree on the endpoint when streaming with function tools', async t => {
  const requests: { url: string; body: Record<string, unknown> }[] = []
  t.mock.method(globalThis, 'fetch', async (url: string, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as Record<string, unknown>
    requests.push({ url, body })
    if (body.stream) return new Response('data: [DONE]\n\n', { headers: { 'Content-Type': 'text/event-stream' } })
    return Response.json(url.endsWith('/responses') ? { output: [], status: 'completed' } : { choices: [{}] })
  })

  for (const [model, path] of [
    ['gpt-6.3-astra', 'responses'],
    ['gpt-4o-mini', 'chat/completions'],
    ['custom/local', 'chat/completions'],
  ] as const) {
    requests.length = 0
    assert.deepEqual(await findModel({ baseUrl, apiKey, preferredModels: [model] }), { model })
    const client = compatibleModel(baseUrl, apiKey, model)
    const { stream } = await client.doStream({
      prompt: [{ role: 'user', content: [{ type: 'text', text: 'Test' }] }],
      tools: [{ type: 'function', name: 'lookup', inputSchema: { type: 'object', properties: {} } }],
    })
    await stream.cancel()
    assert.equal(requests.length, 2)
    for (const [index, request] of requests.entries()) {
      assert.equal(request.url, `${baseUrl}/${path}`)
      assert.equal(request.body.model, model)
      assert.equal(Boolean(request.body.stream), index > 0)
      assert.ok(Array.isArray(request.body.tools) && request.body.tools.length === 1)
      if (path === 'responses') {
        assert.equal(request.body.store, false)
        assert.ok(Array.isArray(request.body.input))
        assert.equal(request.body.tools[0].name, index ? 'lookup' : 'ping')
      } else {
        assert.ok(Array.isArray(request.body.messages))
        assert.equal(request.body.tools[0].function.name, index ? 'lookup' : 'ping')
      }
    }
  }
})
