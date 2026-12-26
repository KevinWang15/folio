import { AI_CONFIG_PATH, type AiClientConfigResponse } from '#shared/ai.ts'
import { SESSION_PATH, type Session } from '#shared/session.ts'
import { api, isAbortError } from '../api.ts'
import { createFolioReadTools } from '../assistant/folioTools.ts'
import { buildAssistantProviders } from '../assistant/gateway.ts'
import { keyControllerFor, loadSavedConnection, type KeyState } from '../assistant/keyStore.ts'
import { endedRun, startAiRun, type AiConnection, type AiRun, type AiRunOptions } from './run.ts'

export type AiStatus = 'ready' | 'signedOut' | 'noKey' | 'notAllowed'

const KEY_WAIT_MS = 35_000

async function resolveConnection(session: Session, signal?: AbortSignal): Promise<AiConnection | null> {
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
    return { provider, values: saved.values }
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
  return startAiRun(conn, { ...options, signal }, createFolioReadTools())
}
