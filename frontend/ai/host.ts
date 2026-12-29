import { connectMcpServers, type McpCallResult } from '@kevinwang15/byok-ai/agent'
import { asSchema } from 'ai'
import { AI_CONFIG_PATH, type AiClientConfigResponse, type AiGatewayPublicConfig } from '#shared/ai.ts'
import { SESSION_PATH, type Session } from '#shared/session.ts'
import { api, isAbortError } from '../api.ts'
import { createFolioReadTools } from '../assistant/folioTools.ts'
import { buildAssistantProviders, createGatewayMcpServers, GATEWAY_PROVIDER_ID } from '../assistant/gateway.ts'
import { keyControllerFor, loadSavedConnection, type KeyState } from '../assistant/keyStore.ts'
import { endedRun, startAiRun, type AiConnection, type AiRun, type AiRunOptions, type GatewayTools, type JsonSchema } from './run.ts'

export type AiStatus = 'ready' | 'signedOut' | 'noKey' | 'notAllowed'

const KEY_WAIT_MS = 35_000

interface Resolved extends AiConnection {
  gateway: AiGatewayPublicConfig | null
}

async function resolveConnection(session: Session, signal?: AbortSignal): Promise<Resolved | null> {
  const username = session.user?.username
  if (!username) return null
  const cfg = await api<AiClientConfigResponse>(AI_CONFIG_PATH, { signal }).catch(() => ({ gateway: null }))
  const providers = buildAssistantProviders(cfg.gateway)

  const matchSaved = () => {
    const saved = loadSavedConnection(username)
    if (!saved) return null
    const provider = providers.find(p => p.id === saved.providerId)
      ?? providers.find(p => p.id === 'compatible')
      ?? providers[0]
    if (!provider || !saved.values.model) return null
    return { provider, values: saved.values, gateway: cfg.gateway }
  }

  const direct = matchSaved()
  if (direct) return direct

  const controller = keyControllerFor(username)
  controller.start(session.abilities.global.includes('ai.use'))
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
  return matchSaved()
}

export async function aiStatus(): Promise<AiStatus> {
  const session = await api<Session>(SESSION_PATH).catch(() => null)
  if (!session?.user) return 'signedOut'
  if (!session.abilities.global.includes('ai.use')) return 'notAllowed'
  const conn = await resolveConnection(session)
  return conn ? 'ready' : 'noKey'
}

export async function runAi(options: AiRunOptions, stop: AbortSignal): Promise<AiRun> {
  const signal = options.signal ? AbortSignal.any([stop, options.signal]) : stop
  let session: Session
  try {
    session = await api<Session>(SESSION_PATH, { signal })
  } catch (error) {
    if (signal.aborted || isAbortError(error)) return endedRun({ status: 'cancelled' })
    return endedRun({ status: 'failed', error: 'Could not check your Folio session. Try again.' })
  }
  if (!session.user) return endedRun({ status: 'unavailable', reason: 'signedOut' })
  if (!session.abilities.global.includes('ai.use')) return endedRun({ status: 'unavailable', reason: 'notAllowed' })
  const conn = await resolveConnection(session, signal)
  if (signal.aborted) return endedRun({ status: 'cancelled' })
  if (!conn) {
    const state = keyControllerFor(session.user.username).state()
    if (state.status === 'failed' || state.status === 'loading') {
      return endedRun({ status: 'failed', error: 'Could not load your saved AI connection. Retry in AI settings.' })
    }
    return endedRun({ status: 'unavailable', reason: 'noKey' })
  }
  let gateway: GatewayTools | undefined
  try {
    gateway = gatewayTools(conn, options.mcpPath)
  } catch (error) {
    return endedRun({ status: 'failed', error: (error as Error).message })
  }
  return startAiRun(conn, { ...options, signal }, createFolioReadTools(), gateway)
}

const MCP_PATH = /^\/mcp(?:\/[a-z0-9]+(?:-[a-z0-9]+)*)?$/

/**
 * The workspace gateway's MCP endpoint at `path`, reached with the user's gateway key: `/mcp` is the
 * configured endpoint, `/mcp/<slug>` one of the gateway's Virtual MCPs beside it. Only when Ask AI is
 * connected to the gateway itself, since a key for another provider means nothing there.
 */
function gatewayServers(conn: Resolved, path = '/mcp') {
  if (typeof path !== 'string' || !MCP_PATH.test(path)) {
    throw new Error(`"${String(path)}" isn't one of the gateway's MCP endpoints: use "/mcp" or "/mcp/<slug>".`)
  }
  if (conn.provider.id !== GATEWAY_PROVIDER_ID || !conn.gateway?.mcpUrl) return null
  const url = conn.gateway.mcpUrl + path.slice('/mcp'.length)
  return createGatewayMcpServers(conn.gateway).map(server => ({ ...server, url, optional: false }))
}

function gatewayTools(conn: Resolved, path?: string): GatewayTools | undefined {
  const servers = gatewayServers(conn, path)
  if (!servers) return undefined
  return async signal => {
    const connection = await connectMcpServers(servers, { values: conn.values, abortSignal: signal })
    return { tools: connection.tools, close: connection.close }
  }
}

export interface McpTool { name: string; description: string; inputSchema: JsonSchema }

/** A connection to the workspace gateway's MCP endpoint, for `ctx.ai.mcp()`. */
export interface AiMcp {
  tools: McpTool[]
  call: (name: string, input: Record<string, unknown>, options?: { signal?: AbortSignal }) => Promise<McpCallResult>
  close: () => Promise<void>
}

export type AiMcpProblem = 'signedOut' | 'notAllowed' | 'noKey' | 'noGateway' | 'unreachable'

/** Why `ctx.ai.mcp()` couldn't connect: `reason` says which, `message` what to do. */
export class AiMcpError extends Error {
  readonly reason: AiMcpProblem
  constructor(reason: AiMcpProblem, message: string) {
    super(message)
    this.name = 'AiMcpError'
    this.reason = reason
  }
}

export async function openMcp(options: { path?: string; signal?: AbortSignal }, stop: AbortSignal): Promise<AiMcp> {
  const signal = options.signal ? AbortSignal.any([stop, options.signal]) : stop
  const session = await api<Session>(SESSION_PATH, { signal })
  if (!session.user) throw new AiMcpError('signedOut', 'Sign in to use the gateway\'s tools.')
  if (!session.abilities.global.includes('ai.use')) throw new AiMcpError('notAllowed', 'You are not allowed to use AI here.')
  const conn = await resolveConnection(session, signal)
  if (!conn) throw new AiMcpError('noKey', 'Connect Ask AI in Settings first.')
  const servers = gatewayServers(conn, options.path)
  if (!servers) throw new AiMcpError('noGateway', 'Gateway tools need Ask AI connected to the workspace gateway.')
  let connection: Awaited<ReturnType<typeof connectMcpServers>>
  try {
    connection = await connectMcpServers(servers, { values: conn.values, abortSignal: signal })
  } catch (error) {
    if (signal.aborted) throw error
    throw new AiMcpError('unreachable', `Could not reach the gateway's MCP tools: ${error instanceof Error ? error.message : String(error)}`)
  }
  const tools = await Promise.all(Object.entries(connection.tools).map(async ([name, tool]) => ({
    name,
    description: typeof tool.description === 'string' ? tool.description : '',
    inputSchema: (await asSchema(tool.inputSchema).jsonSchema) as JsonSchema,
  })))
  return { tools, call: connection.call, close: connection.close }
}
