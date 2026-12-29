/**
 * Local development AI gateway, for trying Ask AI and plugins' `ctx.ai` without a real model: an
 * OpenAI-compatible chat endpoint at /v1 with a small scripted "model", and an MCP endpoint at /mcp with
 * a few tools. Any non-empty key works. Point Folio at it with AI_GATEWAY_URL and AI_GATEWAY_MCP_URL
 * (see .env.example). The model is not clever: it calls a search tool when it has one, then reports what
 * the tool returned, and answers structured requests with values made from their schema.
 */
import '../../backend/env.ts'
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify'
import { z } from 'zod'

const url = new URL(process.env.AI_GATEWAY_URL ?? 'http://127.0.0.1:3011/v1')
const MODELS = (process.env.AI_GATEWAY_MODELS ?? 'mock-model').split(',').map(model => model.trim()).filter(Boolean)

type Json = null | boolean | number | string | Json[] | { [key: string]: Json }
interface Message { role: string; content?: string | Array<{ type: string; text?: string }> | null; tool_calls?: unknown[] }
interface ToolSpec { type: 'function'; function: { name: string; description?: string; parameters?: Schema } }
interface Schema { type?: string | string[]; properties?: Record<string, Schema>; required?: string[]; items?: Schema; enum?: Json[]; minItems?: number; maxItems?: number; minimum?: number; maxLength?: number }
interface ChatRequest { model?: string; messages: Message[]; tools?: ToolSpec[]; stream?: boolean; response_format?: { type: string; json_schema?: { schema?: Schema } } }

const text = (message?: Message) => typeof message?.content === 'string'
  ? message.content
  : (message?.content ?? []).map(part => part.text ?? '').join('')

/** A value that fits `schema`, made from `seed` where text is wanted. */
function sample(schema: Schema | undefined, seed: string, key = 'value'): Json {
  if (!schema) return seed
  if (schema.enum?.length) return schema.enum[0]!
  const type = Array.isArray(schema.type) ? schema.type[0] : schema.type
  if (type === 'object' || schema.properties) {
    const out: Record<string, Json> = {}
    for (const [name, child] of Object.entries(schema.properties ?? {})) out[name] = sample(child, seed, name)
    return out
  }
  if (type === 'array') {
    const count = Math.max(schema.minItems ?? 0, Math.min(schema.maxItems ?? 3, 3))
    return Array.from({ length: count }, (_, i) => sample(schema.items, `${seed} (${i + 1})`, key))
  }
  if (type === 'integer' || type === 'number') return schema.minimum ?? 1
  if (type === 'boolean') return true
  const value = `${key.replace(/_/g, ' ')}: ${seed}`
  return schema.maxLength ? value.slice(0, schema.maxLength) : value
}

/** The scripted model's next turn: a tool call, or a reply. */
function reply(request: ChatRequest): { content: string } | { tool: { name: string; arguments: string } } {
  const messages = request.messages
  const lastUser = [...messages].reverse().find(message => message.role === 'user')
  const question = text(lastUser).split('\n')[0]!.slice(0, 200)
  const afterQuestion = messages.slice(messages.lastIndexOf(lastUser!) + 1)
  const results = afterQuestion.filter(message => message.role === 'tool').map(text)
  const schema = request.response_format?.json_schema?.schema
  if (schema) return { content: JSON.stringify(sample(schema, question)) }
  const search = request.tools?.find(spec => /search/.test(spec.function.name))
  if (search && results.length === 0) {
    const params = search.function.parameters
    const args: Record<string, Json> = {}
    for (const name of params?.required ?? Object.keys(params?.properties ?? {}).slice(0, 1)) {
      args[name] = params?.properties?.[name]?.type === 'string' || !params?.properties?.[name] ? question : sample(params.properties[name], question, name)
    }
    return { tool: { name: search.function.name, arguments: JSON.stringify(args) } }
  }
  if (results.length) {
    // Titles and document ids in what the tools returned, however deep.
    const titles: string[] = [], ids: string[] = []
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk)
      else if (value && typeof value === 'object') {
        const item = value as Record<string, unknown>
        if (typeof item.title === 'string') titles.push(item.title)
        if (item.kind === 'document' && typeof item.id === 'string') ids.push(item.id)
        Object.values(item).forEach(walk)
      }
      else if (typeof value === 'string' && /^[[{]/.test(value)) { try { walk(JSON.parse(value)) } catch { /* plain text */ } }
    }
    results.forEach(walk)
    const show = request.tools?.find(spec => spec.function.name === 'show_pages')
    const shown = afterQuestion.some(message => JSON.stringify(message.tool_calls ?? '').includes('show_pages'))
    if (show && ids.length && !shown) return { tool: { name: 'show_pages', arguments: JSON.stringify({ ids: [...new Set(ids)].slice(0, 5) }) } }
    const found = [...new Set(titles)].slice(0, 5)
    return { content: found.length
      ? `I found ${found.length === 1 ? 'one match' : `${found.length} matches`}: ${found.join('; ')}.`
      : `The tools returned: ${results.join(' ').slice(0, 300)}` }
  }
  return { content: `You said: "${question}". I'm Folio's local mock model, so I can only repeat what you ask and what tools return.` }
}

const app = Fastify({ logger: false })

// Browsers call the gateway directly from Folio's pages.
app.addHook('onRequest', async (request, reply) => {
  reply.header('Access-Control-Allow-Origin', request.headers.origin ?? '*')
  // Whatever the client asks to send: MCP clients add headers of their own (mcp-method, mcp-session-id…).
  reply.header('Access-Control-Allow-Headers', request.headers['access-control-request-headers'] ?? 'authorization, content-type')
  reply.header('Access-Control-Allow-Methods', 'GET, POST, DELETE, OPTIONS')
  reply.header('Access-Control-Expose-Headers', 'mcp-session-id')
  if (request.method === 'OPTIONS') return reply.code(204).send()
  if (!/^Bearer \S+/.test(request.headers.authorization ?? '')) return reply.code(401).send({ error: { message: 'Missing API key.' } })
})

app.get(`${url.pathname}/models`, async () => ({ object: 'list', data: MODELS.map(id => ({ id, object: 'model', owned_by: 'folio-dev' })) }))

app.post(`${url.pathname}/chat/completions`, async (request: FastifyRequest<{ Body: ChatRequest }>, res: FastifyReply) => {
  const body = request.body
  const model = body.model || MODELS[0]
  const next = reply(body)
  const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 }
  const message = 'tool' in next
    ? { role: 'assistant', content: null, tool_calls: [{ id: `call_${Date.now()}`, type: 'function', function: next.tool }] }
    : { role: 'assistant', content: next.content }
  const finish = 'tool' in next ? 'tool_calls' : 'stop'
  if (!body.stream) {
    return { id: 'mock', object: 'chat.completion', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, message, finish_reason: finish }], usage }
  }
  res.raw.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache', 'access-control-allow-origin': request.headers.origin ?? '*' })
  const send = (delta: unknown, finishReason: string | null = null, extra: object = {}) =>
    res.raw.write(`data: ${JSON.stringify({ id: 'mock', object: 'chat.completion.chunk', created: Math.floor(Date.now() / 1000), model, choices: [{ index: 0, delta, finish_reason: finishReason }], ...extra })}\n\n`)
  send({ role: 'assistant' })
  if ('tool' in next) send({ tool_calls: [{ index: 0, ...message.tool_calls![0] as object }] })
  else for (const word of next.content.match(/\S+\s*/g) ?? []) send({ content: word })
  send({}, finish, { usage })
  res.raw.write('data: [DONE]\n\n')
  res.raw.end()
  return res
})

function mcpServer() {
  const server = new McpServer({ name: 'folio-dev-gateway', version: '1.0.0' })
  server.registerTool('web_search', {
    description: 'Search the public web. Returns titles, URLs and snippets.',
    inputSchema: { query: z.string().min(1).max(200).describe('What to search for') },
  }, async ({ query }) => ({
    content: [{
      type: 'text', text: JSON.stringify({
        results: [1, 2, 3].map(n => ({ title: `${query}: result ${n}`, url: `https://example.com/search/${encodeURIComponent(query)}/${n}`, snippet: `A made-up snippet about ${query} (${n}).` })),
      }),
    }],
  }))
  server.registerTool('web_fetch', {
    description: 'Read a web page as text.',
    inputSchema: { url: z.string().url().describe('The page to read') },
  }, async ({ url }) => ({ content: [{ type: 'text', text: `(mock) The page at ${url} says hello.` }] }))
  server.registerTool('current_time', {
    description: 'The current date and time, in UTC.',
    inputSchema: {},
  }, async () => ({ content: [{ type: 'text', text: new Date().toISOString() }] }))
  return server
}

// Stateless MCP over streamable HTTP: a new server and transport for each request.
app.post('/mcp', async (request, reply) => {
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
  await mcpServer().connect(transport)
  const response = await transport.handleRequest(new Request(new URL(request.url, url.origin), {
    method: 'POST', headers: request.headers as Record<string, string>, body: JSON.stringify(request.body),
  }))
  reply.code(response.status)
  response.headers.forEach((value, name) => { if (name !== 'access-control-allow-origin') reply.header(name, value) })
  return reply.send(Buffer.from(await response.arrayBuffer()))
})
app.get('/mcp', async (_request, reply) => reply.code(405).send())

const address = await app.listen({ host: url.hostname, port: Number(url.port || 3011) })
console.log(`Mock AI gateway listening at ${address}${url.pathname} (MCP at ${address}/mcp)`)
