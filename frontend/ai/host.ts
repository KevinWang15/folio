import { connectMcpServers, type McpCallResult } from '@kevinwang15/byok-ai/agent'
import { asSchema } from 'ai'
import type { AiGatewayPublicConfig } from '#shared/ai.ts'
import { mayUseAi, SESSION_PATH, type Session } from '#shared/session.ts'
import { api, isAbortError } from '../api.ts'
import { msg } from '../i18n/messages.ts'
import { createFolioReadTools } from '../assistant/folioTools.ts'
import { aiSettingsFailure, buildAssistantProviders, createGatewayMcpServers, GATEWAY_PROVIDER_ID, loadAiGateway } from '../assistant/providers.ts'
import { keyControllerFor, loadSavedConnection, type KeyState } from '../assistant/keyStore.ts'
import {
  endedRun,
  gatewayUnreachable,
  startAiRun,
  type AiConnection,
  type AiRun,
  type AiRunOptions,
  type AiUnavailable,
  type GatewayTools,
  type JsonSchema,
} from './run.ts'

export type AiStatus = 'ready' | AiUnavailable

const KEY_WAIT_MS = 35_000

interface Resolved extends AiConnection {
  gateway: AiGatewayPublicConfig | null
}

/** Whether AI can run for whoever is signed in: their connection, why not, or what went wrong (`error`). */
type Access = { conn: Resolved } | { reason: AiUnavailable } | { error: string }

async function resolveConnection(username: string, signal?: AbortSignal): Promise<Access> {
  let gateway: AiGatewayPublicConfig | null
  try {
    gateway = await loadAiGateway(signal)
  } catch (error) {
    if (isAbortError(error)) throw error
    return { error: aiSettingsFailure(error) }
  }
  const providers = buildAssistantProviders(gateway)

  const matchSaved = (): Access | null => {
    const saved = loadSavedConnection(username)
    if (!saved?.values.model) return null
    const provider = providers.find(p => p.id === saved.providerId)
    if (!provider) return { error: msg('Your saved AI connection uses a provider this Folio doesn’t offer. Connect again in AI settings.') }
    return { conn: { provider, values: saved.values, gateway } }
  }

  const direct = matchSaved()
  if (direct) return direct

  const controller = keyControllerFor(username)
  controller.start()
  const settled = (s: KeyState) => s.status !== 'idle' && s.status !== 'loading'
  if (!settled(controller.state())) {
    await new Promise<void>(resolve => {
      const timer = setTimeout(done, KEY_WAIT_MS)
      const off = controller.subscribe(() => { if (settled(controller.state())) done() })
      signal?.addEventListener('abort', done, { once: true })
      function done() {
        clearTimeout(timer)
        off()
        signal?.removeEventListener('abort', done)
        resolve()
      }
    })
  }
  const loaded = matchSaved()
  if (loaded) return loaded
  const state = controller.state().status
  return state === 'failed' || state === 'loading'
    ? { error: msg('Could not load your saved AI connection. Retry in AI settings.') }
    : { reason: 'noKey' }
}

/** The one check before a status, a run or an MCP connection: who is signed in, whether they may use AI, and how. */
async function aiAccess(signal?: AbortSignal): Promise<Access> {
  const session = await api<Session>(SESSION_PATH, { signal })
  if (!session.user) return { reason: 'signedOut' }
  if (!mayUseAi(session)) return { reason: 'notAllowed' }
  return resolveConnection(session.user.username, signal)
}

export async function aiStatus(): Promise<AiStatus> {
  const access = await aiAccess()
  if ('error' in access) throw new Error(access.error)
  return 'conn' in access ? 'ready' : access.reason
}

export async function runAi(options: AiRunOptions, stop: AbortSignal): Promise<AiRun> {
  const signal = options.signal ? AbortSignal.any([stop, options.signal]) : stop
  let access: Access
  try {
    access = await aiAccess(signal)
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return endedRun({ status: 'cancelled' })
    return endedRun({ status: 'failed', error: msg('Could not check your Folio session. Try again.') })
  }
  if (signal.aborted) return endedRun({ status: 'cancelled' })
  if ('error' in access) return endedRun({ status: 'failed', error: access.error })
  if ('reason' in access) return endedRun({ status: 'unavailable', reason: access.reason })
  let gateway: ReturnType<typeof gatewayTools>
  try {
    gateway = gatewayTools(access.conn, options.mcpPath)
  } catch (error) {
    return endedRun({ status: 'failed', error: (error as Error).message })
  }
  return startAiRun(access.conn, { ...options, signal }, createFolioReadTools(), gateway)
}

const MCP_PATH = /^\/mcp(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/

const sameEndpoint = (a: string | undefined, b: string) => {
  try {
    const [x, y] = [new URL(a ?? ''), new URL(b)]
    return x.origin === y.origin && x.pathname.replace(/\/+$/, '') === y.pathname.replace(/\/+$/, '')
  } catch {
    return false
  }
}

type GatewayAccess = { servers: ReturnType<typeof createGatewayMcpServers> } | { reason: 'noGateway' | 'otherProvider'; message: string }

/**
 * The workspace gateway's MCP endpoint at `path`, reached with the user's key: `/mcp` is the configured
 * endpoint, `/mcp/<slug>` one of the gateway's Virtual MCPs beside it. The key must be the gateway's: Ask AI
 * connected to the gateway, or to the gateway's own address as an OpenAI-compatible endpoint. Otherwise
 * `reason` and `message` say why the tools can't be reached.
 */
function gatewayAccess(conn: Resolved, path = '/mcp'): GatewayAccess {
  if (typeof path !== 'string' || !MCP_PATH.test(path)) {
    throw new Error(msg('“{path}” isn’t one of the gateway’s MCP endpoints: use “/mcp” or “/mcp/<slug>”.', { path: String(path) }))
  }
  const { gateway } = conn
  if (!gateway) {
    return { reason: 'noGateway', message: msg('This Folio has no workspace AI gateway, so there are no gateway tools. An administrator sets one up with AI_GATEWAY_URL and AI_GATEWAY_MCP_URL.') }
  }
  if (!gateway.mcpUrl) {
    return { reason: 'noGateway', message: msg('{gateway} has no MCP endpoint in this Folio, so there are no gateway tools. An administrator adds it with AI_GATEWAY_MCP_URL.', { gateway: gateway.name }) }
  }
  const viaGateway = conn.provider.id === GATEWAY_PROVIDER_ID || sameEndpoint(String(conn.values.baseURL ?? ''), gateway.url)
  if (!viaGateway) {
    let where = String(conn.provider.name ?? conn.provider.id)
    try { where = new URL(String(conn.values.baseURL)).host } catch { /* a provider without an address */ }
    return {
      reason: 'otherProvider',
      message: msg('Ask AI is connected to {provider}, not to {gateway}, so its key can’t reach the gateway’s tools. Connect Ask AI to {gateway} in Settings.', { provider: where, gateway: gateway.name }),
    }
  }
  const url = gateway.mcpUrl + path.slice('/mcp'.length)
  return { servers: createGatewayMcpServers(gateway).map(server => ({ ...server, url, optional: false })) }
}

function gatewayTools(conn: Resolved, path?: string): GatewayTools | { problem: string } {
  const access = gatewayAccess(conn, path)
  if ('reason' in access) return { problem: access.message }
  return async signal => {
    const connection = await connectMcpServers(access.servers, { values: conn.values, abortSignal: signal })
    return { tools: connection.tools, close: connection.close }
  }
}

interface McpTool { name: string; description: string; inputSchema: JsonSchema }

/** A connection to the workspace gateway's MCP endpoint, for `ctx.ai.mcp()`. */
export interface AiMcp {
  tools: McpTool[]
  call: (name: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<McpCallResult>
  close: () => Promise<void>
}

type AiMcpProblem = AiUnavailable | 'noGateway' | 'otherProvider' | 'unreachable'

/** Why `ctx.ai.mcp()` couldn't connect: `reason` says which, `message` what to do. */
class AiMcpError extends Error {
  readonly reason: AiMcpProblem
  constructor(reason: AiMcpProblem, message: string) {
    super(message)
    this.name = 'AiMcpError'
    this.reason = reason
  }
}

const unavailableMessage = (reason: AiUnavailable) =>
  reason === 'signedOut' ? msg('Sign in to use the gateway’s tools.')
    : reason === 'notAllowed' ? msg('You are not allowed to use AI here.')
      : msg('Connect Ask AI in Settings first.')

export async function openMcp(options: { path?: string; signal?: AbortSignal }, stop: AbortSignal): Promise<AiMcp> {
  const signal = options.signal ? AbortSignal.any([stop, options.signal]) : stop
  const access = await aiAccess(signal)
  if ('error' in access) throw new Error(access.error)
  if ('reason' in access) throw new AiMcpError(access.reason, unavailableMessage(access.reason))
  const gateway = gatewayAccess(access.conn, options.path)
  if ('reason' in gateway) throw new AiMcpError(gateway.reason, gateway.message)
  let connection: Awaited<ReturnType<typeof connectMcpServers>>
  try {
    connection = await connectMcpServers(gateway.servers, { values: access.conn.values, abortSignal: signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new AiMcpError('unreachable', gatewayUnreachable(error))
  }
  const tools = await Promise.all(Object.entries(connection.tools).map(async ([name, tool]) => ({
    name,
    description: typeof tool.description === 'string' ? tool.description : '',
    inputSchema: (await asSchema(tool.inputSchema).jsonSchema) as JsonSchema,
  })))
  return { tools, call: connection.call, close: connection.close }
}
