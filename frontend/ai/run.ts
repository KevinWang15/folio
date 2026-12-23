import type { ProviderPreset, ProviderValues } from '@kevinwang15/byok-ai/agent'
import {
  jsonSchema,
  NoObjectGeneratedError,
  Output,
  stepCountIs,
  streamText,
  tool,
  type ToolExecutionOptions,
  type ToolSet,
} from 'ai'

/**
 * Browser-direct single AI run for Inline AI Copilot and plugins (`ctx.ai.run`).
 * Connects directly from the browser using the reader's saved BYOK provider/model
 * via the AI SDK's `streamText` agent loop under strict step, tool, and token caps.
 */

export interface AiConnection {
  provider: ProviderPreset
  values: ProviderValues
}

export type JsonSchema = Record<string, unknown>

export interface AiTool {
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
  output?: { schema: JsonSchema }
  maxSteps?: number
  maxToolCalls?: number
  maxOutputTokens?: number
  signal?: AbortSignal
}

export type AiEvent =
  | { type: 'text-delta'; text: string }
  | { type: 'tool-start'; id: string; name: string; input: unknown }
  | { type: 'tool-end'; id: string; name: string; output?: unknown; error?: string }

export interface AiResult {
  status: 'done' | 'limit' | 'cancelled' | 'unavailable' | 'failed'
  text: string
  output?: unknown
  toolCalls: number
  usage?: { inputTokens?: number; outputTokens?: number }
  reason?: 'signedOut' | 'noKey' | 'notAllowed'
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

const clamp = (value: number | undefined, fallback: number, max: number, min = 1) =>
  Math.min(max, Math.max(min, Math.floor(Number.isFinite(value) ? value! : fallback)))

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

const errorMessage = (error: unknown) => (error instanceof Error ? error.message : String(error))

function redactKey(text: string, apiKey: string | undefined): string {
  return apiKey && apiKey.length >= 6 ? text.replaceAll(apiKey, '[redacted]') : text
}

function failure(error: unknown, connection: AiConnection): string {
  if (NoObjectGeneratedError.isInstance(error)) return 'The answer was not valid JSON.'
  const raw = errorMessage(error)
  const status = typeof (error as { statusCode?: unknown })?.statusCode === 'number'
    ? (error as { statusCode: number }).statusCode
    : undefined
  const safe = redactKey(raw, connection.values.apiKey)
  if (status === 401 || status === 403) return `The AI provider rejected the API key (HTTP ${status}).`
  if (status) return `${safe} (HTTP ${status})`
  return safe || 'The request to the AI provider failed.'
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

export function startAiRun(connection: AiConnection, options: AiRunOptions, folioReadTools: ToolSet = {}): AiRun {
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

  const result = (async (): Promise<AiResult> => {
    const own = options.tools ?? {}
    const namedFolio = options.folioTools ?? []
    if (typeof options.prompt !== 'string' || !options.prompt.trim()) {
      return finish({ status: 'failed', error: 'AI run requires a non-empty prompt.' })
    }
    const names = [...Object.keys(own), ...namedFolio]
    for (const name of names) {
      if (!TOOL_NAME.test(name)) {
        return finish({ status: 'failed', error: `"${name}" is not a valid tool name (letters, digits, _ and -, up to 64).` })
      }
    }
    const twice = names.find((name, index) => names.indexOf(name) !== index)
    if (twice) {
      return finish({ status: 'failed', error: `The tool "${twice}" is named more than once.` })
    }
    const hasTools = names.length > 0
    if (options.output && hasTools) {
      return finish({ status: 'failed', error: 'Structured output cannot be combined with tools.' })
    }

    const maxSteps = clamp(options.maxSteps, hasTools ? 4 : 1, AI_LIMITS.maxSteps)
    const maxToolCalls = clamp(options.maxToolCalls, DEFAULTS.maxToolCalls, AI_LIMITS.maxToolCalls, 0)
    const maxOutputTokens = clamp(options.maxOutputTokens, DEFAULTS.maxOutputTokens, AI_LIMITS.maxOutputTokens)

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
        return finish({ status: 'failed', error: `Tool "${name}" requires description, inputSchema, and execute.` })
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
        return finish({ status: 'failed', error: `The Folio tool "${name}" is not available or does not exist.` })
      }
      tools[name] = {
        ...found,
        execute: (input: unknown, callOptions: ToolExecutionOptions<unknown>): unknown => {
          spend()
          return execute(input, callOptions)
        },
      }
    }

    const prompt = options.context === undefined
      ? options.prompt
      : `${options.prompt}\n\nContext (JSON):\n${JSON.stringify(options.context)}`
    const outputSchema = options.output?.schema

    try {
      const stream = streamText({
        model: connection.provider.createModel(connection.values),
        ...(options.instructions && { system: options.instructions }),
        messages: [{ role: 'user', content: prompt }],
        ...(hasTools && { tools }),
        stopWhen: stepCountIs(maxSteps),
        maxOutputTokens,
        abortSignal: signal,
        ...(outputSchema && { output: Output.object({ schema: jsonSchema(outputSchema) }) }),
      })

      let text = ''
      for await (const part of stream.fullStream) {
        if (signal.aborted) return finish({ status: 'cancelled' })
        if (part.type === 'text-delta') {
          text += part.text
          if (!outputSchema) emit({ type: 'text-delta', text: part.text })
        } else if (part.type === 'tool-call') {
          emit({ type: 'tool-start', id: part.toolCallId, name: part.toolName, input: part.input })
        } else if (part.type === 'tool-result') {
          emit({ type: 'tool-end', id: part.toolCallId, name: part.toolName, output: part.output })
        } else if (part.type === 'tool-error') {
          emit({ type: 'tool-end', id: part.toolCallId, name: part.toolName, error: errorMessage(part.error) })
        } else if (part.type === 'error') {
          throw part.error
        }
      }

      if (signal.aborted) return finish({ status: 'cancelled' })
      const finishReason = await stream.finishReason
      const totalUsage = await stream.totalUsage
      const usage = {
        ...(totalUsage.inputTokens !== undefined && { inputTokens: totalUsage.inputTokens }),
        ...(totalUsage.outputTokens !== undefined && { outputTokens: totalUsage.outputTokens }),
      }

      if (outputSchema) {
        const parsedOutput = await stream.output
        const mismatch = checkJson(parsedOutput, outputSchema, 'output')
        if (mismatch) {
          return finish({ status: 'failed', text, error: `The answer did not match the output schema: ${mismatch}.`, usage })
        }
        return finish({ status: finishReason === 'length' ? 'limit' : 'done', text, output: parsedOutput, usage })
      }

      const finalText = text || (await stream.text)
      if (!finalText) {
        return finish({ status: 'failed', error: 'The model finished without an answer.', usage })
      }
      return finish({ status: finishReason === 'length' ? 'limit' : 'done', text: finalText, usage })
    } catch (error) {
      if (signal.aborted) return finish({ status: 'cancelled' })
      return finish({ status: 'failed', error: failure(error, connection) })
    }
  })()

  return { events: queue.iterable, result, cancel }
}
