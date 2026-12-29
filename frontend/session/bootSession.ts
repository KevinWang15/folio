import { SESSION_PATH, type Session } from '#shared/session.ts'
import { SETTINGS_PATH, type UserSettings } from '#shared/settings.ts'
import { api } from '../api.ts'

/**
 * Who is signed in, and their settings, fetched while the app's code and styles load. The first render
 * then shows the right account, theme and language instead of a signed-out state that corrects itself.
 */
export interface BootSession {
  session: Session
  /** Null when the account can't read settings; the defaults apply. */
  settings: UserSettings | null
}

/** How long the first render waits for the lookup; after that it shows a loading state until it arrives. */
const FIRST_RENDER_WAIT_MS = 2500
let snapshot: BootSession | null = null
let pending: Promise<BootSession | null> | null = null

async function lookup(): Promise<BootSession | null> {
  try {
    const session = await api<Session>(SESSION_PATH)
    const readsSettings = Boolean(session.user && session.abilities.global.includes('setting.read'))
    const settings = readsSettings ? await api<UserSettings>(SETTINGS_PATH) : null
    snapshot = { session, settings }
  } catch {
    snapshot = null
  }
  return snapshot
}

/** Starts the lookup and resolves when it has finished, or after FIRST_RENDER_WAIT_MS. Never rejects. */
export function prefetchSession(): Promise<BootSession | null> {
  pending = lookup()
  return Promise.race([pending, new Promise<null>(resolve => setTimeout(() => resolve(null), FIRST_RENDER_WAIT_MS))])
}

/** The prefetched session, if it arrived before the first render. */
export const peekBootSession = (): BootSession | null => snapshot

/** The lookup still in flight at the first render, for the provider to wait on rather than ask again. */
export const pendingBootSession = (): Promise<BootSession | null> | null => (snapshot ? null : pending)

/** Called once the provider has mounted: a provider mounted later (after an error, say) asks the server. */
export function clearBootSession(): void {
  snapshot = null
  pending = null
}
