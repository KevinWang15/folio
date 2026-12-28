import { createPrivateKey, generateKeyPairSync, sign, type KeyObject } from 'node:crypto'
import { PUSH_LIMITS, type SendPushTestResponse } from '#shared/push.ts'
import type { Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'

const PUSH_TIMEOUT_MS = 8_000
const PUSH_CONCURRENCY = 8
const VAPID_TTL_SECONDS = 3600
const PUSH_MESSAGE_TTL_SECONDS = 86_400
const PENDING_TEST_TTL_MS = 60_000
const TEST_RATE_WINDOW_MS = 60_000
const TEST_RATE_LIMIT = 10

export interface PushEndpointInfo {
  endpoint: string
  origin: string
  pushService: string
}

/**
 * Validates that a push endpoint belongs to a known public browser Web Push service
 * (SSRF defense: Folio only POSTs empty VAPID wake-up pings to allowlisted vendor relays).
 */
export function parsePushEndpoint(raw: string, options: { allowLocal?: boolean } = {}): PushEndpointInfo | null {
  const trimmed = raw.trim()
  if (!trimmed || trimmed.length > PUSH_LIMITS.endpoint || !URL.canParse(trimmed)) return null
  const url = new URL(trimmed)
  if (url.username || url.password || url.hash) return null

  const host = url.hostname.toLowerCase()
  if (options.allowLocal && (host === '127.0.0.1' || host === 'localhost') && (url.protocol === 'http:' || url.protocol === 'https:')) {
    return { endpoint: url.href, origin: url.origin, pushService: 'Local test push' }
  }

  if (url.protocol !== 'https:' || url.port !== '') return null

  if (host === 'fcm.googleapis.com' || host === 'android.googleapis.com') {
    return { endpoint: url.href, origin: url.origin, pushService: 'Chrome (FCM)' }
  }
  if (host.endsWith('.notify.windows.com') && host.length > '.notify.windows.com'.length) {
    return { endpoint: url.href, origin: url.origin, pushService: 'Edge (WNS)' }
  }
  if (host === 'web.push.apple.com' || (host.endsWith('.push.apple.com') && host.length > '.push.apple.com'.length)) {
    return { endpoint: url.href, origin: url.origin, pushService: 'Safari (APNs)' }
  }
  if (host === 'updates.push.services.mozilla.com' || (host.endsWith('.push.services.mozilla.com') && host.length > '.push.services.mozilla.com'.length)) {
    return { endpoint: url.href, origin: url.origin, pushService: 'Firefox (Autopush)' }
  }
  return null
}

/** Signs an RFC 8292 VAPID Authorization header (`vapid t=<ES256 JWT>, k=<base64url raw P-256 pubkey>`). */
export function signVapidAuthorization(params: {
  audience: string
  subject: string
  publicKey: string
  privateKey: KeyObject
  nowSeconds?: number
}): string {
  const now = params.nowSeconds ?? Math.floor(Date.now() / 1000)
  const header = Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })).toString('base64url')
  const payload = Buffer.from(JSON.stringify({
    aud: params.audience,
    exp: now + VAPID_TTL_SECONDS,
    sub: params.subject,
  })).toString('base64url')
  const unsigned = `${header}.${payload}`
  const signature = sign('sha256', Buffer.from(unsigned), {
    key: params.privateKey,
    dsaEncoding: 'ieee-p1363',
  }).toString('base64url')
  return `vapid t=${unsigned}.${signature}, k=${params.publicKey}`
}

/** Generates a fresh ECDSA P-256 VAPID keypair (uncompressed 65-byte raw public key + PKCS#8 PEM private key). */
export function generateVapidKeypair(): { publicKey: string; privateKeyPem: string } {
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' })
  const jwk = publicKey.export({ format: 'jwk' })
  if (typeof jwk.x !== 'string' || typeof jwk.y !== 'string') {
    throw new Error('Failed to export VAPID P-256 public key coordinates')
  }
  const rawPublicKey = Buffer.concat([
    Buffer.from([0x04]),
    Buffer.from(jwk.x, 'base64url'),
    Buffer.from(jwk.y, 'base64url'),
  ]).toString('base64url')
  const privateKeyPem = privateKey.export({ format: 'pem', type: 'pkcs8' }).toString()
  return { publicKey: rawPublicKey, privateKeyPem }
}

/** Loads Folio's singleton VAPID keypair from PostgreSQL, generating and persisting it on first boot. */
export async function ensureVapidKeypair(db: Database): Promise<{ publicKey: string; privateKey: KeyObject }> {
  const existing = await db.query<{ public_key: string; private_key_pem: string }>(
    'SELECT public_key, private_key_pem FROM web_push_vapid WHERE id = 1',
  )
  if (existing.rows[0]) {
    return {
      publicKey: existing.rows[0].public_key,
      privateKey: createPrivateKey(existing.rows[0].private_key_pem),
    }
  }
  const generated = generateVapidKeypair()
  await db.query(
    `INSERT INTO web_push_vapid (id, public_key, private_key_pem)
     VALUES (1, $1, $2)
     ON CONFLICT (id) DO NOTHING`,
    [generated.publicKey, generated.privateKeyPem],
  )
  const { rows: [saved] } = await db.query<{ public_key: string; private_key_pem: string }>(
    'SELECT public_key, private_key_pem FROM web_push_vapid WHERE id = 1',
  )
  return {
    publicKey: saved.public_key,
    privateKey: createPrivateKey(saved.private_key_pem),
  }
}

export interface WebPushService {
  readonly vapidPublicKey: string
  upsertSubscription(input: { userId: string; endpoint: string; userAgent: string }): Promise<{ pushService: string }>
  removeSubscription(userId: string, endpoint: string): Promise<void>
  /** Sends non-blocking zero-data wake-up pings to all registered browsers of `userIds`. */
  wakeUsers(userIds: readonly string[]): void
  /** Sends (immediately or after `delaySeconds`) a real wake-up ping to one registered browser of `userId`. */
  sendTest(input: { userId: string; endpoint: string; delaySeconds: number }): Promise<SendPushTestResponse>
  /** Consumes an unexpired test-ping marker for `userId` (preferring the matching `endpoint`), if one was just triggered. */
  consumePendingTest(userId: string, endpoint?: string): boolean
  /** Clears any scheduled delayed test timers on graceful server shutdown. */
  close(): void
}

interface PushDeliveryResult {
  ok: boolean
  status: number | null
  latencyMs: number
  expired: boolean
  error?: string
}

export interface CreateWebPushOptions {
  db: Database
  /** VAPID `sub` claim: Folio's site URL (e.g. `https://folio.example.com`). */
  subject: string
  vapidPublicKey: string
  vapidPrivateKey: KeyObject
  allowLocal?: boolean
  fetchImpl?: typeof fetch
  logger?: { warn(obj: unknown, msg: string): void }
}

/** Normalizes `site` into a valid RFC 8292 `sub` URI (`https://...` or fallback `mailto:`). */
export function vapidSubjectOf(site: string): string {
  try {
    const parsed = new URL(site)
    if (parsed.protocol === 'https:') return parsed.origin
  } catch { /* fallback below */ }
  return 'mailto:notifications@folio.local'
}

export function createWebPushService(options: CreateWebPushOptions): WebPushService {
  const { db, subject, vapidPublicKey, vapidPrivateKey, allowLocal = false, logger } = options
  const fetchFn = options.fetchImpl ?? fetch

  const pendingTests = new Map<string, number>()
  const testAttempts = new Map<string, number[]>()
  const pendingTimers = new Set<ReturnType<typeof setTimeout>>()

  function checkTestRateLimit(userId: string) {
    const now = Date.now()
    const recent = (testAttempts.get(userId) ?? []).filter(ts => now - ts < TEST_RATE_WINDOW_MS)
    if (recent.length >= TEST_RATE_LIMIT) throw new ApiProblem('tooManyPushTests')
    recent.push(now)
    testAttempts.set(userId, recent)
  }

  async function sendWakePing(endpoint: string, origin: string): Promise<PushDeliveryResult> {
    const started = Date.now()
    try {
      const response = await fetchFn(endpoint, {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
        headers: {
          Authorization: signVapidAuthorization({
            audience: origin,
            subject,
            publicKey: vapidPublicKey,
            privateKey: vapidPrivateKey,
          }),
          TTL: String(PUSH_MESSAGE_TTL_SECONDS),
          Urgency: 'normal',
          'Content-Length': '0',
        },
      })
      const latencyMs = Date.now() - started
      const expired = response.status === 404 || response.status === 410
      const ok = response.status >= 200 && response.status < 300
      let error: string | undefined
      if (!ok) {
        const text = (await response.text().catch(() => '')).replace(/\s+/g, ' ').trim().slice(0, 160)
        error = text || `HTTP ${response.status}`
      }
      return { ok, status: response.status, latencyMs, expired, ...(error && { error }) }
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)
      return { ok: false, status: null, latencyMs: Date.now() - started, expired: false, error: message }
    }
  }

  async function deliverAndMaintain(row: { id: string; endpoint: string }): Promise<PushDeliveryResult> {
    const parsed = parsePushEndpoint(row.endpoint, { allowLocal })
    if (!parsed) {
      await db.query('DELETE FROM push_subscriptions WHERE id = $1', [row.id]).catch(() => undefined)
      return { ok: false, status: null, latencyMs: 0, expired: true, error: 'Invalid stored endpoint' }
    }
    const result = await sendWakePing(parsed.endpoint, parsed.origin)
    if (result.ok) {
      await db.query('UPDATE push_subscriptions SET last_pushed_at = now() WHERE id = $1', [row.id]).catch(() => undefined)
    } else if (result.expired) {
      await db.query('DELETE FROM push_subscriptions WHERE id = $1', [row.id]).catch(() => undefined)
    } else {
      logger?.warn({ pushService: parsed.pushService, status: result.status, error: result.error }, 'Web Push wake-up ping failed')
    }
    return result
  }

  async function dispatchUsers(userIds: readonly string[]) {
    const unique = [...new Set(userIds)]
    if (unique.length === 0) return
    const { rows } = await db.query<{ id: string; endpoint: string }>(
      'SELECT id, endpoint FROM push_subscriptions WHERE user_id = ANY($1::uuid[])',
      [unique],
    )
    if (rows.length === 0) return
    let cursor = 0
    const workerCount = Math.min(PUSH_CONCURRENCY, rows.length)
    await Promise.all(Array.from({ length: workerCount }, async () => {
      while (cursor < rows.length) {
        const next = rows[cursor++]
        if (next) await deliverAndMaintain(next)
      }
    }))
  }

  return {
    vapidPublicKey,

    async upsertSubscription({ userId, endpoint, userAgent }) {
      const parsed = parsePushEndpoint(endpoint, { allowLocal })
      if (!parsed) throw new ApiProblem('invalidPushEndpoint')
      const trimmedUa = userAgent.slice(0, 500)

      // Check per-user cap unless this exact endpoint is already registered for this user.
      const { rows: [counts] } = await db.query<{ total: number; owns: boolean }>(
        `SELECT count(*)::int AS total,
                bool_or(endpoint = $2) AS owns
           FROM push_subscriptions
          WHERE user_id = $1`,
        [userId, parsed.endpoint],
      )
      if (!counts?.owns && (counts?.total ?? 0) >= PUSH_LIMITS.subscriptionsPerUser) {
        throw new ApiProblem('tooManyPushSubscriptions')
      }

      // If another user previously used this exact browser profile without unsubscribing,
      // transferring the unique endpoint guarantees pings never cross users.
      await db.query(
        `INSERT INTO push_subscriptions (user_id, endpoint, user_agent)
         VALUES ($1, $2, $3)
         ON CONFLICT (endpoint) DO UPDATE
           SET user_id = EXCLUDED.user_id,
               user_agent = EXCLUDED.user_agent,
               updated_at = now()`,
        [userId, parsed.endpoint, trimmedUa],
      )
      return { pushService: parsed.pushService }
    },

    async removeSubscription(userId, endpoint) {
      const trimmed = endpoint.trim()
      if (!trimmed) return
      await db.query('DELETE FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2', [userId, trimmed])
    },

    wakeUsers(userIds) {
      void dispatchUsers(userIds).catch((error: unknown) => {
        logger?.warn({ err: error }, 'Failed to dispatch Web Push wake-up pings')
      })
    },

    async sendTest({ userId, endpoint, delaySeconds }) {
      const parsed = parsePushEndpoint(endpoint, { allowLocal })
      if (!parsed) throw new ApiProblem('invalidPushEndpoint')
      const { rows: [row] } = await db.query<{ id: string; endpoint: string }>(
        'SELECT id, endpoint FROM push_subscriptions WHERE user_id = $1 AND endpoint = $2',
        [userId, parsed.endpoint],
      )
      if (!row) throw new ApiProblem('pushSubscriptionNotFound')
      checkTestRateLimit(userId)

      const delay = Math.max(0, Math.min(PUSH_LIMITS.testDelayMaxSeconds, Math.trunc(delaySeconds)))
      const pendingKey = `${userId}\0${parsed.endpoint}`
      pendingTests.set(pendingKey, Date.now() + PENDING_TEST_TTL_MS + delay * 1000)

      if (delay > 0) {
        const timer = setTimeout(() => {
          pendingTimers.delete(timer)
          void deliverAndMaintain(row).catch((error: unknown) => {
            logger?.warn({ err: error }, 'Delayed Web Push test ping failed')
          })
        }, delay * 1000)
        timer.unref()
        pendingTimers.add(timer)
        return { scheduled: true, delaySeconds: delay, pushService: parsed.pushService }
      }

      const result = await deliverAndMaintain(row)
      if (!result.ok) pendingTests.delete(pendingKey)
      return {
        scheduled: false,
        ok: result.ok,
        pushService: parsed.pushService,
        status: result.status,
        latencyMs: result.latencyMs,
        ...(result.expired && { expired: true }),
        ...(result.error && { error: result.error }),
      }
    },

    consumePendingTest(userId, endpoint) {
      const now = Date.now()
      if (endpoint) {
        const exactKey = `${userId}\0${endpoint}`
        const expiresAt = pendingTests.get(exactKey)
        if (expiresAt !== undefined) {
          pendingTests.delete(exactKey)
          if (expiresAt >= now) return true
        }
      }
      const prefix = `${userId}\0`
      for (const [key, expiresAt] of pendingTests) {
        if (!key.startsWith(prefix)) continue
        pendingTests.delete(key)
        if (expiresAt >= now) return true
      }
      return false
    },

    close() {
      for (const timer of pendingTimers) clearTimeout(timer)
      pendingTimers.clear()
    },
  }
}
