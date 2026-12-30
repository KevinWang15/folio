import {
  agentProblem,
  runAgentLoop,
  type ProviderPreset,
  type ProviderValues,
} from '@kevinwang15/byok-ai/agent'
import {
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  tool,
  type ToolExecutionOptions,
  type ToolSet,
} from 'ai'
import { msg } from '../i18n/messages.ts'

/**
 * Browser-direct single AI run for Inline AI Copilot and plugins (`ctx.ai.run`).
 * Runs on `@kevinwang15/byok-ai/agent`'s `runAgentLoop` + `agentProblem` so tool-budget
 * final answer forcing, empty-response retry, `maxRetries: 0`, and credential-redacted
 * error extraction stay consistent with Ask AI.
 */

export interface AiConnection {
  provider: ProviderPreset
  values: ProviderValues
}

export type JsonSchema = Record<string, unknown>

interface AiTool {
  description: string
  inputSchema: JsonSchema
  execute: (input: never, options: { signal: AbortSignal }) => unknown
}

export interface AiRunOptions {
  prompt: string
  instructions?: string
  context?: unknown
  tools?: Record<string, AiTool>
  folioTools?: readonly string[]
  /** Tools of the workspace gateway's MCP endpoint, by name. */
  gatewayTools?: readonly string[]
  /** Where `gatewayTools` are: `/mcp` (the gateway's endpoint, the default) or a Virtual MCP's `/mcp/<slug>`. */
  mcpPath?: string
  output?: { schema: JsonSchema }
  maxSteps?: number
  maxToolCalls?: number
  maxOutputTokens?: number
  signal?: AbortSignal
}

type AiEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-start'; id: string; name: string; input: unknown }
  | { type: 'tool-end'; id: string; name: string; output?: unknown; error?: string }

/** Why AI can't run: nobody is signed in, they may not use AI, or they haven't connected Ask AI. */
export type AiUnavailable = 'signedOut' | 'notAllowed' | 'noKey'

interface AiResult {
  status: 'done' | 'limit' | 'cancelled' | 'unavailable' | 'failed'
  text: string
  output?: unknown
  toolCalls: number
  usage?: { inputTokens?: number; outputTokens?: number }
  reason?: AiUnavailable
  /** What went wrong, for people to read. */
  error?: string
}

export interface AiRun {
  events: AsyncIterable<AiEvent>
  result: Promise<AiResult>
  cancel: () => void
}

export const AI_LIMITS = { maxSteps: 8, maxToolCalls: 10, maxOutputTokens: 4000 } as const
const DEFAULTS = { maxToolCalls: 4, maxOutputTokens: 1200 } as const
const TOOL_NAME = /^[a-zA-Z0-9_-]{1,64}$/

/** The smallest value each limit takes; the largest is in `AI_LIMITS`. */
const LIMIT_MINIMUMS = { maxSteps: 1, maxToolCalls: 0, maxOutputTokens: 1 } as const

export function checkJson(value: unknown, schema: JsonSchema, path = 'input'): string | null {
  const type = schema.type
  if (type !== undefined) {
    const types = Array.isArray(type) ? type : [type]
    const actual = value === null ? 'null' : Array.isArray(value) ? 'array' : typeof value
    const fits = types.some(
      want => want === actual || (want === 'integer' && Number.isInteger(value)) || (want === 'number' && actual === 'number'),
    )
    if (!fits) return `${path} should be ${types.join(' or ')}`
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(option => JSON.stringify(option) === JSON.stringify(value))) {
    return `${path} should be one of ${schema.enum.map(option => JSON.stringify(option)).join(', ')}`
  }
  if ('const' in schema && JSON.stringify(schema.const) !== JSON.stringify(value)) {
    return `${path} should be ${JSON.stringify(schema.const)}`
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) return `${path} should be at least ${schema.minLength} characters`
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) return `${path} should be at most ${schema.maxLength} characters`
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) return `${path} should be at least ${schema.minimum}`
    if (typeof schema.maximum === 'number' && value > schema.maximum) return `${path} should be at most ${schema.maximum}`
  }
  if (Array.isArray(value)) {
    if (typeof schema.minItems === 'number' && value.length < schema.minItems) return `${path} should have at least ${schema.minItems} items`
    if (typeof schema.maxItems === 'number' && value.length > schema.maxItems) return `${path} should have at most ${schema.maxItems} items`
    if (schema.items && typeof schema.items === 'object') {
      for (const [index, item] of value.entries()) {
        const problem = checkJson(item, schema.items as JsonSchema, `${path}[${index}]`)
        if (problem) return problem
      }
    }
  }
  if (value !== null && typeof value === 'object' && !Array.isArray(value)) {
    const record = value as Record<string, unknown>
    const properties = (schema.properties ?? {}) as Record<string, JsonSchema>
    for (const key of Array.isArray(schema.required) ? (schema.required as string[]) : []) {
      if (!(key in record)) return `${path}.${key} is required`
    }
    for (const [key, item] of Object.entries(record)) {
      if (key in properties) {
        const problem = checkJson(item, properties[key]!, `${path}.${key}`)
        if (problem) return problem
      } else if (schema.additionalProperties === false) {
        return `${path}.${key} isn't allowed`
      }
    }
  }
  return null
}

function eventQueue() {
  const queued: AiEvent[] = []
  let ended = false
  let wake: (() => void) | null = null
  const notify = () => { wake?.(); wake = null }
  return {
    push(event: AiEvent) {
      if (!ended) {
        queued.push(event)
        notify()
      }
    },
    end() {
      ended = true
      notify()
    },
    iterable: {
      async *[Symbol.asyncIterator]() {
        for (;;) {
          while (queued.length > 0) yield queued.shift()!
          if (ended) return
          await new Promise<void>(resolve => { wake = resolve })
        }
      },
    } satisfies AsyncIterable<AiEvent>,
  }
}

/** An error's own message, shown after Folio's own; here even a network error's "Failed to fetch" helps. */
const detailOf = (error: unknown) => (error instanceof Error ? error.message : String(error))

/** Why the workspace gateway's MCP tools couldn't be reached. */
export const gatewayUnreachable = (error: unknown) =>
  msg('Could not reach the gateway’s MCP tools: {detail}', { detail: detailOf(error) })

function failure(error: unknown, connection: AiConnection): string {
  if (NoObjectGeneratedError.isInstance(error)) return msg('The answer was not valid JSON.')
  const problem = agentProblem(error, { provider: connection.provider, values: connection.values })
  if (problem.reason === 'connectionLost') return msg('Connection to the AI provider was lost.')
  return problem.detail || msg('The request to the AI provider failed.')
}

export function endedRun(outcome: Omit<AiResult, 'text' | 'toolCalls'> & { text?: string }): AiRun {
  const empty: AsyncIterable<AiEvent> = {
    async *[Symbol.asyncIterator]() {
      // no events
    },
  }
  return {
    events: empty,
    result: Promise.resolve({ text: '', toolCalls: 0, ...outcome }),
    cancel: () => undefined,
  }
}

/** Opens the workspace gateway's MCP tools for one run; Folio passes it when the gateway has an endpoint. */
export type GatewayTools = (signal: AbortSignal) => Promise<{ tools: ToolSet; close: () => Promise<void> }>

/**
 * `gateway` opens the workspace gateway's tools, or says why there are none; a run that names gateway
 * tools then fails with that reason.
 */
export function startAiRun(connection: AiConnection, options: AiRunOptions, folioReadTools: ToolSet, gateway: GatewayTools | { problem: string }): AiRun {
  const queue = eventQueue()
  const controller = new AbortController()
  const outer = options.signal
  const cancel = () => controller.abort()
  outer?.addEventListener('abort', cancel, { once: true })
  if (outer?.aborted) cancel()
  const signal = controller.signal
  const emit = (event: AiEvent) => {
    if (!signal.aborted) queue.push(event)
  }

  let toolCalls = 0
  const finish = (result: Omit<AiResult, 'text' | 'toolCalls'> & { text?: string }): AiResult => {
    outer?.removeEventListener('abort', cancel)
    queue.end()
    return { text: '', toolCalls, ...result }
  }

  let closeGateway: (() => Promise<void>) | undefined
  const result = (async (): Promise<AiResult> => {
    const own = options.tools ?? {}
    const namedFolio = options.folioTools ?? []
    const namedGateway = options.gatewayTools ?? []
    if (typeof options.prompt !== 'string' || !options.prompt.trim()) {
      return finish({ status: 'failed', error: msg('An AI run needs a prompt.') })
    }
    const names = [...Object.keys(own), ...namedFolio, ...namedGateway]
    for (const name of names) {
      if (!TOOL_NAME.test(name)) {
        return finish({ status: 'failed', error: msg('“{name}” isn’t a valid tool name: use up to 64 letters, digits, _ and -.', { name }) })
      }
    }
    const twice = names.find((name, index) => names.indexOf(name) !== index)
    if (twice) {
      return finish({ status: 'failed', error: msg('The tool “{name}” is named more than once.', { name: twice }) })
    }
    const hasTools = names.length > 0
    if (options.output && hasTools) {
      return finish({ status: 'failed', error: msg('Structured output can’t be combined with tools.') })
    }

    for (const name of ['maxSteps', 'maxToolCalls', 'maxOutputTokens'] as const) {
      const value = options[name]
      const min = LIMIT_MINIMUMS[name], max = AI_LIMITS[name]
      if (value !== undefined && !(Number.isInteger(value) && value >= min && value <= max)) {
        return finish({ status: 'failed', error: msg('{name} must be a whole number from {min} to {max}.', { name, min, max }) })
      }
    }
    const maxSteps = options.maxSteps ?? (hasTools ? 4 : 1)
    const maxToolCalls = options.maxToolCalls ?? DEFAULTS.maxToolCalls
    const maxOutputTokens = options.maxOutputTokens ?? DEFAULTS.maxOutputTokens

    const spend = () => {
      if (toolCalls >= maxToolCalls) throw new Error('No more tool calls are allowed in this run.')
      toolCalls += 1
    }

    const tools: ToolSet = {}
    for (const [name, spec] of Object.entries(own)) {
      if (
        typeof spec?.execute !== 'function'
        || typeof spec.description !== 'string'
        || typeof spec.inputSchema !== 'object'
        || spec.inputSchema === null
        || Array.isArray(spec.inputSchema)
      ) {
        return finish({ status: 'failed', error: msg('The tool “{name}” needs a description, an inputSchema and execute.', { name }) })
      }
      const execute = spec.execute as (input: unknown, opts: { signal: AbortSignal }) => unknown
      tools[name] = tool({
        description: spec.description,
        inputSchema: jsonSchema(spec.inputSchema),
        execute: async (input: unknown, { abortSignal }) => {
          spend()
          const problem = checkJson(input, spec.inputSchema)
          if (problem) throw new Error(`Invalid input: ${problem}.`)
          return (await execute(input, { signal: abortSignal ?? signal })) ?? null
        },
      })
    }

    for (const name of namedFolio) {
      const found = folioReadTools[name]
      const execute = found?.execute
      if (!execute) {
        return finish({ status: 'failed', error: msg('Folio has no tool “{name}”.', { name }) })
      }
      tools[name] = {
        ...found,
        execute: (input: unknown, callOptions: ToolExecutionOptions<unknown>): unknown => {
          spend()
          return execute(input, callOptions)
        },
      }
    }

    if (namedGateway.length) {
      if ('problem' in gateway) return finish({ status: 'failed', error: gateway.problem })
      let listed: Awaited<ReturnType<GatewayTools>>
      try {
        listed = await gateway(signal)
      } catch (error) {
        if (signal.aborted) return finish({ status: 'cancelled' })
        return finish({ status: 'failed', error: gatewayUnreachable(error) })
      }
      closeGateway = listed.close
      const missing = namedGateway.filter(name => !listed.tools[name]?.execute)
      if (missing.length) {
        const tools = Object.keys(listed.tools)
        return finish({
          status: 'failed',
          error: tools.length
            ? msg('The gateway has no tool {missing} for your key. It has: {tools}.', { missing: missing.map(n => `“${n}”`).join(', '), tools: tools.join(', ') })
            : msg('The gateway has no tool {missing} for your key, and no other tools either.', { missing: missing.map(n => `“${n}”`).join(', ') }),
        })
      }
      for (const name of namedGateway) {
        const found = listed.tools[name]!
        const execute = found.execute!
        tools[name] = { ...found, execute: (input: unknown, callOptions: ToolExecutionOptions<unknown>): unknown => { spend(); return execute(input, callOptions) } }
      }
    }

    const prompt = options.context === undefined
      ? options.prompt
      : `${options.prompt}\n\nContext (JSON):\n${JSON.stringify(options.context)}`
    const outputSchema = options.output?.schema

    try {
      const loop = runAgentLoop({
        model: connection.provider.createModel(connection.values),
        ...(options.instructions && { system: options.instructions }),
        messages: [{ role: 'user', content: prompt }],
        ...(hasTools && { tools }),
        maxSteps,
        ...(hasTools && { maxToolCalls }),
        maxOutputTokens,
        abortSignal: signal,
        ...(outputSchema && { output: Output.object({ schema: jsonSchema(outputSchema) }) }),
      })

      let next = await loop.next()
      while (!next.done) {
        if (signal.aborted) return finish({ status: 'cancelled' })
        const ev = next.value
        if (ev.type === 'text-delta') {
          if (!outputSchema) emit({ type: 'text-delta', text: ev.text })
        } else if (ev.type === 'tool-call') {
          emit({ type: 'tool-start', id: ev.toolCallId, name: ev.toolName, input: ev.input })
        } else if (ev.type === 'tool-result') {
          emit({ type: 'tool-end', id: ev.toolCallId, name: ev.toolName, output: ev.output })
        } else if (ev.type === 'tool-error') {
          emit({ type: 'tool-end', id: ev.toolCallId, name: ev.toolName, error: detailOf(ev.error) })
        }
        next = await loop.next()
      }

      if (signal.aborted) return finish({ status: 'cancelled' })
      const final = next.value
      const usage = {
        ...(final.usage.inputTokens !== undefined && { inputTokens: final.usage.inputTokens }),
        ...(final.usage.outputTokens !== undefined && { outputTokens: final.usage.outputTokens }),
      }

      if (outputSchema) {
        const mismatch = checkJson(final.output, outputSchema, 'output')
        if (mismatch) {
          return finish({ status: 'failed', text: final.text, error: msg('The answer didn’t match the output schema: {problem}.', { problem: mismatch }), usage })
        }
        return finish({
          status: final.outcome === 'length' || final.outcome === 'steps' ? 'limit' : 'done',
          text: final.text,
          output: final.output,
          usage,
        })
      }

      if (final.outcome === 'empty' || !final.text) {
        return finish({ status: 'failed', error: msg('The model finished without an answer.'), usage })
      }
      return finish({
        status: final.outcome === 'length' || final.outcome === 'steps' ? 'limit' : 'done',
        text: final.text,
        usage,
      })
    } catch (error) {
      if (signal.aborted) return finish({ status: 'cancelled' })
      return finish({ status: 'failed', error: failure(error, connection) })
    }
  })()

  // The gateway's connection lives as long as the run.
  const settled = result.finally(() => closeGateway?.().catch(() => undefined))
  return { events: queue.iterable, result: settled, cancel }
}
