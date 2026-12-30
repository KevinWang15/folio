import assert from 'node:assert/strict'
import test from 'node:test'
import type { LanguageModelV3StreamPart } from '@ai-sdk/provider'
import { jsonSchema } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'
import { checkJson, startAiRun, type AiConnection } from '../frontend/ai/run.ts'

const NO_GATEWAY = { problem: 'This Folio has no workspace AI gateway.' }

test('checkJson validates against the schema and a run with invalid options fails without calling the model', async () => {
  const schema = {
    type: 'object',
    required: ['title', 'score'],
    additionalProperties: false,
    properties: {
      title: { type: 'string', minLength: 2, maxLength: 50 },
      score: { type: 'integer', minimum: 1, maximum: 5 },
      tags: { type: 'array', items: { type: 'string' }, maxItems: 3 },
    },
  }
  assert.equal(checkJson({ title: 'Good', score: 4, tags: ['a'] }, schema), null)
  assert.match(checkJson({ title: 'X', score: 4 }, schema)!, /at least 2/)
  assert.match(checkJson({ title: 'Good', score: 4.5 }, schema)!, /integer/)
  assert.match(checkJson({ title: 'Good', score: 4, extra: true }, schema)!, /isn't allowed/)

  const dummyConn: AiConnection = {
    provider: {
      id: 'dummy',
      label: 'Dummy',
      fields: [],
      createModel: () => { throw new Error('Should not invoke model on invalid options') },
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-1234567890' },
  }

  const emptyPrompt = await startAiRun(dummyConn, { prompt: '   ' }, {}, NO_GATEWAY).result
  assert.equal(emptyPrompt.status, 'failed')

  const badToolName = await startAiRun(dummyConn, {
    prompt: 'hi',
    tools: { 'bad name!': { description: 'x', inputSchema: { type: 'object' }, execute: () => null } },
  }, {}, NO_GATEWAY).result
  assert.equal(badToolName.status, 'failed')

  const outputWithTools = await startAiRun(dummyConn, {
    prompt: 'hi',
    folioTools: ['search_workspace'],
    output: { schema: { type: 'object' } },
  }, {}, NO_GATEWAY).result
  assert.equal(outputWithTools.status, 'failed')

  for (const [option, value, range] of [['maxSteps', 9, '1 to 8'], ['maxToolCalls', -1, '0 to 10'], ['maxOutputTokens', 1.5, '1 to 4000']] as const) {
    const outOfRange = await startAiRun(dummyConn, { prompt: 'hi', [option]: value }, {}, NO_GATEWAY).result
    assert.equal(outOfRange.status, 'failed')
    assert.equal(outOfRange.error, `${option} must be a whole number from ${range}.`)
  }
})

test('a run streams text, executes tools, and redacts the API key from provider errors', async () => {
  let step = 0
  const streamingModel = new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      if (step === 1) {
        return {
          stream: simulateReadableStream({
            chunks: [
              { type: 'tool-call', toolCallId: 'call-1', toolName: 'lookup_note', input: JSON.stringify({ id: 'n1' }) },
              {
                type: 'finish',
                finishReason: { unified: 'tool-calls', raw: 'tool_calls' },
                usage: {
                  inputTokens: { total: 10, noCache: 10, cacheRead: 0, cacheWrite: 0 },
                  outputTokens: { total: 5, text: 5, reasoning: 0 },
                },
              },
            ],
          }),
        }
      }
      return {
        stream: simulateReadableStream({
          chunks: [
            { type: 'text-start', id: 't1' },
            { type: 'text-delta', id: 't1', delta: 'Summary: ' },
            { type: 'text-delta', id: 't1', delta: 'All green.' },
            { type: 'text-end', id: 't1' },
            {
              type: 'finish',
              finishReason: { unified: 'stop', raw: 'stop' },
              usage: {
                inputTokens: { total: 20, noCache: 20, cacheRead: 0, cacheWrite: 0 },
                outputTokens: { total: 8, text: 8, reasoning: 0 },
              },
            },
          ],
        }),
      }
    },
  })

  const conn: AiConnection = {
    provider: {
      id: 'mock',
      label: 'Mock',
      fields: [],
      createModel: () => streamingModel,
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-super-secret-token-999' },
  }

  const run = startAiRun(conn, {
    prompt: 'Summarize note n1',
    tools: {
      lookup_note: {
        description: 'Look up a note',
        inputSchema: { type: 'object', required: ['id'], properties: { id: { type: 'string' } } },
        execute: (input: { id: string }) => ({ id: input.id, status: 'green' }),
      },
    },
  }, {}, NO_GATEWAY)

  const seen: string[] = []
  for await (const ev of run.events) {
    seen.push(ev.type)
  }
  const result = await run.result
  assert.equal(result.status, 'done')
  assert.equal(result.text, 'Summary: All green.')
  assert.equal(result.toolCalls, 1)
  for (const type of ['tool-start', 'tool-end', 'text-delta']) assert.ok(seen.includes(type), type)

  const failingModel = new MockLanguageModelV3({
    doStream: async () => {
      throw new Error('Upstream rejected key sk-super-secret-token-999 with 401')
    },
  })
  const failingConn: AiConnection = {
    provider: {
      id: 'mock-fail',
      label: 'Mock Fail',
      fields: [],
      createModel: () => failingModel,
    } as unknown as AiConnection['provider'],
    values: { apiKey: 'sk-super-secret-token-999' },
  }
  const failed = await startAiRun(failingConn, { prompt: 'Hello' }, {}, NO_GATEWAY).result
  assert.equal(failed.status, 'failed')
  assert.ok(failed.error)
  assert.doesNotMatch(failed.error, /sk-super-secret-token-999/)
})

test('gateway tools come from the gateway, count toward the limit, and close with the run', async () => {
  let step = 0
  const model = new MockLanguageModelV3({
    doStream: async () => {
      step += 1
      const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 }, outputTokens: { total: 1, text: 1, reasoning: 0 } }
      return {
        stream: simulateReadableStream<LanguageModelV3StreamPart>({
          chunks: step === 1
            ? [
                { type: 'tool-call', toolCallId: 'c1', toolName: 'web_search', input: JSON.stringify({ query: 'folio' }) },
                { type: 'finish', finishReason: { unified: 'tool-calls', raw: 'tool_calls' }, usage },
              ]
            : [
                { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Found it.' }, { type: 'text-end', id: 't' },
                { type: 'finish', finishReason: { unified: 'stop', raw: 'stop' }, usage },
              ],
        }),
      }
    },
  })
  const conn = { provider: { id: 'mock', createModel: () => model }, values: {} } as unknown as AiConnection
  const calls: unknown[] = []
  let closed = 0
  const gateway = async () => ({
    tools: {
      web_search: { description: 'Search', inputSchema: jsonSchema({ type: 'object' }), execute: async (input: unknown) => { calls.push(input); return { content: [{ type: 'text', text: 'one result' }] } } },
    },
    close: async () => { closed += 1 },
  })

  const run = startAiRun(conn, { prompt: 'Look up folio', gatewayTools: ['web_search'] }, {}, gateway as never)
  for await (const _event of run.events) { /* drain */ }
  const result = await run.result
  assert.equal(result.status, 'done')
  assert.equal(result.text, 'Found it.')
  assert.equal(result.toolCalls, 1)
  assert.deepEqual(calls, [{ query: 'folio' }])
  assert.equal(closed, 1, 'the gateway connection closes when the run ends')

  const missing = await startAiRun(conn, { prompt: 'x', gatewayTools: ['nope'] }, {}, gateway as never).result
  assert.equal(missing.status, 'failed')
  assert.match(missing.error!, /no tool “nope”.*It has: web_search/)
  // When the gateway can't be used, the run fails with the reason Folio gives.
  const otherProvider = await startAiRun(conn, { prompt: 'x', gatewayTools: ['web_search'] }, {}, { problem: 'Ask AI is connected to api.example.com.' }).result
  assert.equal(otherProvider.status, 'failed')
  assert.equal(otherProvider.error, 'Ask AI is connected to api.example.com.')
})
