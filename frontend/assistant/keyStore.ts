import { msg } from '../i18n/messages.ts'
import { useSyncExternalStore } from 'react'
import { defaultConnectionKey, loadConnection, saveConnection } from '@kevinwang15/byok-ai/connection'
import {
  AI_KEYS_PATH,
  type AiKeyResponse,
  type SaveAiKeyInput,
  type StoredAiKey,
} from '#shared/ai.ts'
import { api } from '../api.ts'
import { desktopApp } from '../desktopApp.ts'
import { useSession } from '../session/SessionProvider.tsx'

export type KeyState =
  | { status: 'idle' }
  | { status: 'loading' }
  | { status: 'ready'; key: StoredAiKey }
  | { status: 'empty' }
  | { status: 'failed'; failure: Error }

interface KeyController {
  state: () => KeyState
  subscribe: (listener: () => void) => () => void
  /** Loads the saved key, once. */
  start: () => void
  retry: () => Promise<Error | undefined>
  save: (input: SaveAiKeyInput) => Promise<StoredAiKey>
  remove: () => Promise<void>
}

const IDLE_STATE: KeyState = { status: 'idle' }

export const askScopeKey = (username: string | null) =>
  username ? `folio.assistant.${username}` : 'folio.assistant.guest'

export const askConnectionKey = (username: string | null) =>
  defaultConnectionKey(askScopeKey(username))

const GUEST_CONTROLLER: KeyController = {
  state: () => IDLE_STATE,
  subscribe: () => () => undefined,
  start: () => undefined,
  retry: async () => undefined,
  save: () => Promise.reject(new Error(msg('Sign in required'))),
  remove: () => Promise.resolve(),
}

function createKeyController(username: string): KeyController {
  const connectionKey = askConnectionKey(username)
  let state: KeyState = { status: 'idle' }
  let generation = 0
  const listeners = new Set<() => void>()

  const set = (next: KeyState) => {
    state = next
    for (const listener of listeners) listener()
  }

  const syncToByok = (key: StoredAiKey | null) => {
    if (!key) {
      saveConnection(connectionKey, undefined)
      return
    }
    saveConnection(connectionKey, {
      providerId: key.providerId,
      values: { baseURL: key.baseUrl, apiKey: key.apiKey, model: key.model },
    })
  }

  const runLoad = async (runId: number): Promise<KeyState> => {
    let key: StoredAiKey | null
    try {
      const res = await api<AiKeyResponse>(AI_KEYS_PATH)
      key = res.key
    } catch (error) {
      if (runId !== generation) return state
      syncToByok(null)
      return { status: 'failed', failure: error instanceof Error ? error : new Error(String(error)) }
    }
    if (runId !== generation) return state
    if (!key) {
      syncToByok(null)
      return { status: 'empty' }
    }
    syncToByok(key)
    return { status: 'ready', key }
  }

  const launch = async () => {
    const runId = ++generation
    set({ status: 'loading' })
    const next = await runLoad(runId)
    if (runId !== generation) return
    set(next)
    if (next.status === 'failed') return next.failure
  }

  return {
    state: () => state,
    subscribe: listener => {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
    start() {
      if (state.status === 'idle') void launch()
    },
    async retry() {
      if (state.status !== 'loading') return launch()
    },
    async save(input) {
      const runId = ++generation
      const saved = await api<StoredAiKey>(AI_KEYS_PATH, { method: 'PUT', body: input })
      // The desktop app keeps its own copy for its search box's Ask AI.
      desktopApp?.aiChanged()
      if (runId === generation) {
        syncToByok(saved)
        set({ status: 'ready', key: saved })
      }
      return saved
    },
    async remove() {
      const runId = ++generation
      await api<void>(AI_KEYS_PATH, { method: 'DELETE' })
      desktopApp?.aiChanged()
      if (runId === generation) {
        syncToByok(null)
        set({ status: 'empty' })
      }
    },
  }
}

const controllers = new Map<string, KeyController>()

export function keyControllerFor(username: string | null): KeyController {
  if (!username) return GUEST_CONTROLLER
  let ctrl = controllers.get(username)
  if (!ctrl) {
    ctrl = createKeyController(username)
    controllers.set(username, ctrl)
  }
  return ctrl
}

export function clearCachedConnection(username: string | null): void {
  saveConnection(askConnectionKey(username), undefined)
  if (username) controllers.delete(username)
}

export function loadSavedConnection(username: string | null) {
  return loadConnection(askConnectionKey(username))
}

export function useAiKeyStore(): { controller: KeyController; state: KeyState } {
  const { session } = useSession()
  const username = session?.user?.username ?? null
  const controller = keyControllerFor(username)
  return {
    controller,
    state: useSyncExternalStore(controller.subscribe, controller.state),
  }
}
