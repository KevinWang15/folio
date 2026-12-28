import { locales, type Locale } from '#shared/locale.ts'
import { createHash, randomBytes } from 'node:crypto'
import type { FastifyInstance, FastifyRequest } from 'fastify'
import {
  SIGNUP_COMPLETE_PATH, SIGNUP_REQUEST_PATH, SIGNUP_RESEND_SECONDS, SIGNUP_USERNAME_PATTERN,
  SIGNUP_VERIFY_PATH, PASSWORD_LOGIN_LIMITS, type CompleteSignupRequest,
} from '#shared/session.ts'
import { withAccessLock } from '../access/lock.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Client, Database } from '../db.ts'
import { ApiProblem } from '../errors.ts'
import { filled } from '../schemas.ts'
import type { Accounts } from './accounts.ts'
import { cookieNames, cookieOptions, type Authentication } from './authentication.ts'
import { emailAddress, signupMessage, type SignupMailer } from './mail.ts'
import { hashPassword } from './password.ts'
import { routeAccess } from './routeAuthz.ts'

const digest = (token: string) => createHash('sha256').update(token).digest()
const tokenSchema = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' }

async function addressAvailable(client: Client, email: string): Promise<boolean> {
  const result = await client.query(
    `SELECT 1 FROM users WHERE lower(trim(email)) = $1 OR lower(username) = $1
     UNION ALL SELECT 1 FROM user_passwords WHERE lower(login_username) = $1 LIMIT 1`,
    [email],
  )
  return result.rowCount === 0
}

// Admission is independent of account eligibility and provider response time.
// Repeated requests share a single row, cooldown and hourly delivery budget.
async function enqueue(db: Database, email: string, locale: Locale) {
  await db.query(
    `INSERT INTO signup_requests (email, locale)
     SELECT $1, $3 WHERE (SELECT count(*) FROM signup_requests WHERE requested_at > now() - interval '1 hour') < 1000
     ON CONFLICT (email) DO UPDATE SET
       locale = EXCLUDED.locale, requested_at = now(), next_attempt_at = now(), attempts = 0,
       sends = CASE WHEN signup_requests.window_start <= now() - interval '1 hour' THEN 1 ELSE signup_requests.sends + 1 END,
       window_start = CASE WHEN signup_requests.window_start <= now() - interval '1 hour' THEN now() ELSE signup_requests.window_start END
     WHERE signup_requests.requested_at <= now() - make_interval(secs => $2)
       AND (signup_requests.sends < 5 OR signup_requests.window_start <= now() - interval '1 hour')`,
    [email, SIGNUP_RESEND_SECONDS, locale],
  )
}

function startDelivery(app: FastifyInstance, db: Database, site: string, send: SignupMailer) {
  let active: Promise<void> | undefined
  let stopping = false
  let pending = false

  // Lease one job atomically. A crash leaves a retryable row without persisting
  // the raw token or keeping a database transaction open across a network call.
  async function deliverNext(): Promise<boolean> {
    const token = randomBytes(32).toString('base64url')
    const hash = digest(token)
    const { rows: [job] } = await db.query<{ email: string; locale: Locale; attempts: number }>(
      `UPDATE signup_requests SET token_hash = $1, expires_at = now() + interval '24 hours',
              next_attempt_at = now() + interval '2 minutes', attempts = attempts + 1
        WHERE email = (
          SELECT email FROM signup_requests WHERE next_attempt_at <= now()
            AND requested_at > now() - interval '15 minutes' AND attempts < 3
          ORDER BY next_attempt_at LIMIT 1 FOR UPDATE SKIP LOCKED
        ) RETURNING email, locale, attempts`,
      [hash],
    )
    if (!job) return false
    let retry = false
    if (await addressAvailable(db, job.email)) {
      try {
        await send(signupMessage(job.email, site, token, job.locale))
        app.log.info('Sign-up email accepted by provider')
      } catch {
        // SMTP errors can contain message bodies, recipients or credentials.
        app.log.warn({ attempt: job.attempts }, 'Sign-up email delivery failed')
        retry = job.attempts < 3
      }
    }
    await db.query(
      `UPDATE signup_requests SET next_attempt_at = CASE WHEN $2 THEN now() + interval '30 seconds' END
        WHERE token_hash = $1 AND attempts = $3`, [hash, retry, job.attempts],
    )
    return true
  }

  function wake() {
    if (stopping) return
    if (active) { pending = true; return }
    active = (async () => {
      do {
        pending = false
        while (!stopping && await deliverNext()) { /* drain due jobs */ }
      } while (pending && !stopping)
    })().catch(() => app.log.warn('Could not process sign-up mail queue')).finally(() => { active = undefined })
  }

  const timer = setInterval(wake, 15_000)
  timer.unref()
  app.addHook('onReady', async () => { wake() })
  app.addHook('onClose', async () => {
    stopping = true
    clearInterval(timer)
    await active
  })
  return wake
}

async function verify(db: Database, token: string): Promise<string> {
  const { rows: [row] } = await db.query<{ email: string }>(
    'SELECT email FROM signup_requests WHERE token_hash = $1 AND expires_at > now()', [digest(token)],
  )
  if (!row) throw new ApiProblem('signupLinkInvalid')
  return row.email
}

export function signupRoutes(app: FastifyInstance, options: {
  db: Database
  site: string
  secure: boolean
  send: SignupMailer
  authn: Authentication
  accounts: Accounts
}) {
  const { db, site, secure, send, authn, accounts } = options
  const wake = startDelivery(app, db, site, send)
  // Separate budgets so sign-up traffic cannot lock anyone out of password login.
  const attempts = new Map<string, { until: number; count: number }>()
  async function guard(request: FastifyRequest) {
    const key = request.ip
    const now = Date.now()
    let bucket = attempts.get(key)
    if (!bucket || bucket.until <= now) {
      bucket = { until: now + 15 * 60_000, count: 0 }
      if (attempts.size >= 10_000) attempts.delete(attempts.keys().next().value!)
      attempts.set(key, bucket)
    }
    if (++bucket.count > 30) {
      throw new ApiProblem('tooManySignupAttempts', { headers: { 'Retry-After': String(Math.ceil((bucket.until - now) / 1000)) } })
    }
    if (await authn.caller(request)) throw new ApiProblem('conflict', { detail: 'Sign out before creating a new account.' })
  }

  const common = { config: routeAccess.public(), bodyLimit: 4096, preHandler: guard }
  app.post<{ Body: { email: string; locale?: Locale } }>(SIGNUP_REQUEST_PATH, {
    ...common,
    schema: { body: { type: 'object', additionalProperties: false, required: ['email'], properties: { email: filled(200), locale: { type: 'string', enum: locales } } } },
  }, async (request, reply) => {
    const email = request.body.email.trim().toLowerCase()
    if (!emailAddress.safeParse(email).success) throw new ApiProblem('invalidInput', { detail: 'Enter a valid email address.' })
    await enqueue(db, email, request.body.locale ?? 'en')
    wake()
    return reply.header('Cache-Control', 'no-store').status(202).send({ accepted: true })
  })

  app.post<{ Body: { token: string } }>(SIGNUP_VERIFY_PATH, {
    ...common,
    schema: { body: { type: 'object', additionalProperties: false, required: ['token'], properties: { token: tokenSchema } } },
  }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    return { email: await verify(db, request.body.token) }
  })

  app.post<{ Body: CompleteSignupRequest }>(SIGNUP_COMPLETE_PATH, {
    ...common,
    schema: {
      body: {
        type: 'object', additionalProperties: false, required: ['token', 'username', 'name', 'password'],
        properties: {
          token: tokenSchema,
          username: { type: 'string', pattern: SIGNUP_USERNAME_PATTERN },
          name: { ...filled(120), pattern: '^[^\\u0000-\\u001f\\u007f]+$' },
          password: { type: 'string', minLength: PASSWORD_LOGIN_LIMITS.passwordMin, maxLength: PASSWORD_LOGIN_LIMITS.passwordMax },
        },
      },
    },
  }, async (request, reply) => {
    const { token, username, name, password } = request.body
    if (!name.trim() || password.length > PASSWORD_LOGIN_LIMITS.passwordMax) throw new ApiProblem('invalidInput')
    // Check the link before spending CPU on scrypt, then consume it exactly once
    // in the transaction that creates the private workspace and session.
    const email = await verify(db, token)
    const passwordHash = await hashPassword(password)
    const session = await withAccessLock(db, async client => {
      const used = await client.query(
        'DELETE FROM signup_requests WHERE token_hash = $1 AND expires_at > now()', [digest(token)],
      )
      if (!used.rowCount || !await addressAvailable(client, email)) throw new ApiProblem('signupLinkInvalid')
      const created = await accounts.createAccount(client, { username, name, email, signup: { passwordHash } })
      await client.query('UPDATE users SET last_signed_in_at = now(), last_active_at = now() WHERE id = $1', [created.id])
      await client.query('UPDATE user_passwords SET last_signed_in_at = now() WHERE user_id = $1', [created.id])
      await writeAudit(client, actorFromRequest(request, created.id), {
        action: 'auth.signup', targetType: 'User', targetId: created.id, after: { method: 'email' },
      })
      return accounts.startSession(created.id, client)
    })
    reply.setCookie(cookieNames(secure).session, session.token, { ...cookieOptions(secure), expires: session.expires })
    return reply.header('Cache-Control', 'no-store').status(201).send({ created: true })
  })
}
