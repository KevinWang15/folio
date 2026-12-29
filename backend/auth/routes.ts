import type { FastifyInstance } from 'fastify'
import {
  CALLBACK_PATH,
  CHANGE_PASSWORD_PATH,
  IMPERSONATION_PATH,
  PASSWORD_LOGIN_LIMITS,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
  TOKEN_SESSION_PATH,
  SIGN_IN_PATH,
  SIGN_IN_PROBLEM_PARAM,
  type ImpersonationRequest,
  type PasswordSignInRequest,
  type Session,
  type SignInProblem,
} from '#shared/session.ts'
import type { Database } from '../db.ts'
import { actorFromRequest, writeAudit } from '../audit.ts'
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import { loadReader } from '../access/load.ts'
import { withAccessLock } from '../access/lock.ts'
import { abilitiesOf, isFullAdministrator, isPrivilegedAccount } from '../access/policy.ts'
import { availableSearchTypes, searchAccessOf } from '../access/visibility.ts'
import { ApiProblem } from '../errors.ts'
import { filled, uuid } from '../schemas.ts'
import type { Accounts } from './accounts.ts'
import { cookieNames, cookieOptions, type Authentication } from './authentication.ts'
import { SignInCancelled, type OidcSignIn, type PendingSignIn } from './oidc.ts'
import { createPasswordRateLimiter, type PasswordRateLimiter } from './password.ts'
import { routeAccess } from './routeAuthz.ts'

const SIGN_IN_MINUTES = 10
const SITE = new URL('http://folio.invalid')

function sitePath(value: string): string | undefined {
  if (!value.startsWith('/')) return undefined
  try {
    const url = new URL(value, SITE)
    return url.origin === SITE.origin ? `${url.pathname}${url.search}` : undefined
  } catch {
    return undefined
  }
}

function readPending(value: string | undefined): (PendingSignIn & { returnTo: string }) | undefined {
  if (value === undefined) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch {
    return undefined
  }
  const { state, nonce, codeVerifier, returnTo } = (parsed ?? {}) as Record<string, unknown>
  if (![state, nonce, codeVerifier, returnTo].every(part => typeof part === 'string')) return undefined
  const path = sitePath(returnTo as string)
  return path === undefined
    ? undefined
    : { state: state as string, nonce: nonce as string, codeVerifier: codeVerifier as string, returnTo: path }
}

function withProblem(path: string, problem: SignInProblem): string {
  const url = new URL(path, SITE)
  url.searchParams.set(SIGN_IN_PROBLEM_PARAM, problem)
  return `${url.pathname}${url.search}`
}

export function authRoutes(
  app: FastifyInstance,
  {
    db,
    accounts,
    signIn,
    signupEnabled,
    secure,
    passwordRateLimiter,
    authn,
    access,
    prefix,
    onUserSessionsRevoked,
  }: {
    db: Database
    accounts: Accounts
    signIn: OidcSignIn | null
    signupEnabled: boolean
    secure: boolean
    passwordRateLimiter?: PasswordRateLimiter
    authn: Authentication
    access: Access
    prefix: string
    onUserSessionsRevoked?: (userId: string) => void
  },
) {
  const { session: SESSION_COOKIE, signIn: SIGN_IN_COOKIE } = cookieNames(secure)
  const page = (path: string) => `${prefix}${path}`
  const cookie = cookieOptions(secure)
  const limiter = passwordRateLimiter ?? createPasswordRateLimiter()

  async function sessionOf(caller: Awaited<ReturnType<Authentication['caller']>>): Promise<Session> {
    const reader = await access.reader(caller?.user.id ?? null)
    const abilities = abilitiesOf(reader.principal)
    const searchTypes = availableSearchTypes(searchAccessOf(reader, caller?.via === 'token' ? caller.permissions : undefined))
    if (!caller) {
      return { user: null, abilities, oidcEnabled: signIn !== null, signupEnabled, searchTypes }
    }
    const { id, name, username, email, givenName, avatar } = caller.user
    const base: Session = {
      user: { id, name, username, email: email ?? null, givenName, ...(avatar && { avatar }) },
      abilities,
      oidcEnabled: signIn !== null,
      signupEnabled,
      canReadManagedGroups: await access.canReadManagedGroups(reader),
      searchTypes,
    }
    if (caller.via === 'token') return { ...base, permissions: caller.permissions }
    return caller.impersonator
      ? { ...base, impersonator: { id: caller.impersonator.id, name: caller.impersonator.name, username: caller.impersonator.username } }
      : base
  }

  app.get<{ Querystring: { returnTo?: string } }>(
    SIGN_IN_PATH,
    {
      config: routeAccess.public(),
      schema: { querystring: { type: 'object', additionalProperties: false, properties: { returnTo: { type: 'string', maxLength: 2048 } } } },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const returnTo = sitePath(request.query.returnTo ?? '/')
      if (returnTo === undefined) throw new ApiProblem('invalidInput', { detail: 'returnTo must be a path on this site.' })
      if (!signIn) return reply.redirect(page(`/login?returnTo=${encodeURIComponent(returnTo)}`))
      let started: Awaited<ReturnType<OidcSignIn['start']>>
      try {
        started = await signIn.start()
      } catch (error) {
        request.log.error(error, 'Failed to start OIDC sign-in')
        return reply.redirect(page(withProblem(returnTo, 'failed')))
      }
      reply.setCookie(SIGN_IN_COOKIE, JSON.stringify({ ...started.pending, returnTo }), { ...cookie, maxAge: SIGN_IN_MINUTES * 60 })
      return reply.redirect(started.url.href)
    },
  )

  app.get(CALLBACK_PATH, { config: routeAccess.public() }, async (request, reply) => {
    reply.header('Cache-Control', 'no-store')
    const pending = readPending(request.cookies[SIGN_IN_COOKIE])
    reply.clearCookie(SIGN_IN_COOKIE, cookie)
    if (!pending || !signIn) {
      return reply.redirect(page(withProblem('/', 'failed')))
    }
    try {
      const identity = await signIn.finish(new URL(request.url, SITE).searchParams, pending)
      const user = await accounts.provision(identity)
      if (user.created) request.log.info({ user: user.id, username: identity.username }, 'Provisioned user on first OIDC sign-in')
      const previous = authn.sessionToken(request)
      const session = await withAccessLock(db, async client => {
        const { rows: [acct] } = await client.query<{ disabledAt: Date | null }>(
          'SELECT disabled_at AS "disabledAt" FROM users WHERE id = $1',
          [user.id],
        )
        if (!acct || acct.disabledAt !== null) {
          throw new ApiProblem('forbidden', { detail: 'This account has been disabled.' })
        }
        if (previous) await accounts.endSession(previous, client)
        const started = await accounts.startSession(user.id, client)
        await writeAudit(client, actorFromRequest(request, user.id), {
          action: 'auth.login',
          targetType: 'User',
          targetId: user.id,
          after: { method: 'oidc', created: user.created },
        })
        return started
      })
      reply.setCookie(SESSION_COOKIE, session.token, { ...cookie, expires: session.expires })
      return reply.redirect(page(pending.returnTo))
    } catch (error) {
      if (error instanceof SignInCancelled) return reply.redirect(page(withProblem(pending.returnTo, 'cancelled')))
      request.log.warn(error, 'OIDC callback failed')
      return reply.redirect(page(withProblem(pending.returnTo, 'failed')))
    }
  })

  app.post<{ Body: PasswordSignInRequest }>(
    PASSWORD_SESSION_PATH,
    {
      config: routeAccess.public(),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['username', 'password'],
          properties: {
            username: filled(PASSWORD_LOGIN_LIMITS.username),
            password: { type: 'string', minLength: 1, maxLength: PASSWORD_LOGIN_LIMITS.passwordMax },
          },
        },
      },
    },
    async (request, reply): Promise<Session> => {
      reply.header('Cache-Control', 'no-store')
      const clientIp = request.ip || 'unknown'
      const { username, password } = request.body
      limiter.check(clientIp, username)

      const verified = await accounts.authenticatePasswordWithHash(username, password)
      if (!verified) {
        limiter.recordFailure(clientIp, username)
        request.log.warn({ login: username, ip: clientIp }, 'Password sign-in failed')
        await writeAudit(db, actorFromRequest(request, null), {
          action: 'auth.login_fail',
          targetType: 'User',
          after: { login: username.trim().toLowerCase() },
        })
        throw new ApiProblem('invalidCredentials')
      }

      const previous = authn.sessionToken(request)
      const started = await withAccessLock(db, async client => {
        // Re-verify inside the lock that the account is still active and the password hash did not change during scrypt.
        const { rows: [current] } = await client.query<{ passwordHash: string; disabledAt: Date | null }>(
          `SELECT up.password_hash AS "passwordHash", u.disabled_at AS "disabledAt"
             FROM user_passwords up
             JOIN users u ON u.id = up.user_id
            WHERE up.user_id = $1`,
          [verified.user.id],
        )
        if (!current || current.disabledAt !== null || current.passwordHash !== verified.passwordHash) {
          throw new ApiProblem('invalidCredentials')
        }
        await client.query('UPDATE users SET last_signed_in_at = now(), last_active_at = now() WHERE id = $1', [verified.user.id])
        await client.query('UPDATE user_passwords SET last_signed_in_at = now() WHERE user_id = $1', [verified.user.id])
        if (previous) await accounts.endSession(previous, client)
        const session = await accounts.startSession(verified.user.id, client)
        await writeAudit(client, actorFromRequest(request, verified.user.id), {
          action: 'auth.login',
          targetType: 'User',
          targetId: verified.user.id,
          after: { method: 'password' },
        })
        return session
      })

      limiter.recordSuccess(username)
      request.log.info({ user: verified.user.id, username: verified.user.username, ip: clientIp }, 'Password sign-in succeeded')
      reply.setCookie(SESSION_COOKIE, started.token, { ...cookie, expires: started.expires })
      return sessionOf({ via: 'session', user: verified.user })
    },
  )

  // Signs a browser (usually a headless one run by a script) in with a personal access token, so pages,
  // files and live collaboration work as for a person. The session has the token's permissions, can't
  // manage tokens, ends no later than the token, and is deleted when the token is revoked or regenerated.
  app.post(TOKEN_SESSION_PATH, { config: routeAccess.authenticated({ allowImpersonation: false }) }, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.caller(request)
    if (caller?.via !== 'token' || request.headers.authorization === undefined) {
      throw new ApiProblem('tokenRequired')
    }
    const previous = authn.sessionToken(request)
    if (previous) await accounts.endSession(previous)
    const started = await accounts.startSession(caller.user.id, undefined, { id: caller.tokenId, expiresAt: caller.tokenExpiresAt ?? null })
    await writeAudit(db, actorFromRequest(request, caller.user.id), {
      action: 'auth.login',
      targetType: 'User',
      targetId: caller.user.id,
      after: { method: 'token' },
    })
    reply.setCookie(SESSION_COOKIE, started.token, { ...cookie, expires: started.expires })
    return sessionOf(caller)
  })

  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    CHANGE_PASSWORD_PATH,
    {
      config: routeAccess.session({ allowImpersonation: false }),
      schema: {
        body: {
          type: 'object',
          additionalProperties: false,
          required: ['currentPassword', 'newPassword'],
          properties: {
            currentPassword: { type: 'string', minLength: 1, maxLength: PASSWORD_LOGIN_LIMITS.passwordMax },
            newPassword: { type: 'string', minLength: PASSWORD_LOGIN_LIMITS.passwordMin, maxLength: PASSWORD_LOGIN_LIMITS.passwordMax },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      if (caller.impersonator) {
        throw new ApiProblem('forbidden', { detail: 'Cannot change password while impersonating another user.' })
      }
      const clientIp = request.ip || 'unknown'
      const rateKey = `pwchange:${caller.user.id}`
      limiter.check(clientIp, rateKey)
      const verified = await accounts.verifyUserPasswordWithHash(caller.user.id, request.body.currentPassword)
      if (!verified) {
        limiter.recordFailure(clientIp, rateKey)
        await writeAudit(db, actorFromRequest(request, caller.user.id), {
          action: 'auth.login_fail',
          targetType: 'User',
          targetId: caller.user.id,
          after: { reason: 'password_change_invalid_current' },
        })
        throw new ApiProblem('invalidCredentials', { detail: 'Current password is incorrect.' })
      }
      const currentToken = authn.sessionToken(request)
      await withAccessLock(db, async client => {
        if (!currentToken || !(await accounts.findSession(currentToken, client))) {
          throw new ApiProblem('signInRequired')
        }
        const { rows: [current] } = await client.query<{ passwordHash: string; disabledAt: Date | null }>(
          `SELECT up.password_hash AS "passwordHash", u.disabled_at AS "disabledAt"
             FROM user_passwords up
             JOIN users u ON u.id = up.user_id
            WHERE up.user_id = $1`,
          [caller.user.id],
        )
        if (!current || current.disabledAt !== null || current.passwordHash !== verified.passwordHash) {
          throw new ApiProblem('invalidCredentials', { detail: 'Password was updated elsewhere; please try again.' })
        }
        await accounts.setPassword({ userId: caller.user.id, username: caller.user.username, password: request.body.newPassword }, client)
        await accounts.revokeUserSessions(caller.user.id, { exceptToken: currentToken, client })
        await writeAudit(client, actorFromRequest(request, caller.user.id), {
          action: 'auth.password_change',
          targetType: 'User',
          targetId: caller.user.id,
        })
      })
      limiter.recordSuccess(rateKey)
      onUserSessionsRevoked?.(caller.user.id)
      return { ok: true }
    },
  )

  app.get(SESSION_PATH, { config: routeAccess.public() }, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    return sessionOf(await authn.caller(request))
  })

  app.put<{ Body: ImpersonationRequest }>(
    IMPERSONATION_PATH,
    {
      config: routeAccess.session(),
      schema: { body: { type: 'object', required: ['userId'], additionalProperties: false, properties: { userId: uuid } } },
    },
    async (request, reply): Promise<Session> => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      const me = caller.impersonator ?? caller.user
      const token = authn.sessionToken(request)!
      if (request.body.userId === me.id) {
        await withAccessLock(db, async client => {
          const actorReader = await loadReader(client, me.id)
          authorize(actorReader, 'user.impersonate')
          await accounts.stopActing(token, client)
          if (caller.impersonator) {
            await writeAudit(client, actorFromRequest(request, me.id), {
              action: 'auth.impersonate_stop',
              targetType: 'User',
              targetId: caller.user.id,
            })
          }
        })
        return sessionOf({ via: 'session', user: me })
      }
      const acting = await withAccessLock(db, async client => {
        const actorReader = await loadReader(client, me.id)
        authorize(actorReader, 'user.impersonate')
        // Delegated `user.impersonate` holders cannot impersonate Full Admins or privileged admin accounts.
        if (!isFullAdministrator(actorReader.tree, actorReader.principal)) {
          const targetReader = await loadReader(client, request.body.userId)
          if (isPrivilegedAccount(targetReader.tree, targetReader.principal)) {
            throw new ApiProblem('forbidden', { detail: 'Only full administrators may impersonate privileged accounts.' })
          }
        }
        const target = await accounts.actAs(token, request.body.userId, client)
        if (!target) throw new ApiProblem('personNotFound')
        await writeAudit(client, actorFromRequest(request, me.id), {
          action: 'auth.impersonate_start',
          targetType: 'User',
          targetId: target.id,
          after: { targetUsername: target.username },
        })
        return target
      })
      request.log.info({ impersonator: me.username, impersonated: acting.username }, 'Impersonation started')
      return sessionOf({ via: 'session', user: acting, impersonator: me })
    },
  )

  app.delete(IMPERSONATION_PATH, { config: routeAccess.session() }, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    const me = caller.impersonator ?? caller.user
    await withAccessLock(db, async client => {
      await accounts.stopActing(authn.sessionToken(request)!, client)
      if (caller.impersonator) {
        await writeAudit(client, actorFromRequest(request, me.id), {
          action: 'auth.impersonate_stop',
          targetType: 'User',
          targetId: caller.user.id,
        })
      }
    })
    if (caller.impersonator) {
      request.log.info({ impersonator: me.username, impersonated: caller.user.username }, 'Impersonation stopped')
    }
    return sessionOf({ via: 'session', user: me })
  })

  app.delete(SESSION_PATH, { config: routeAccess.public() }, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.caller(request)
    const token = authn.sessionToken(request)
    if (token) await accounts.endSession(token)
    if (caller?.via === 'session') {
      const realId = caller.impersonator?.id ?? caller.user.id
      onUserSessionsRevoked?.(realId)
      await writeAudit(db, actorFromRequest(request, realId), {
        action: 'auth.logout',
        targetType: 'User',
        targetId: realId,
      })
    }
    reply.clearCookie(SESSION_COOKIE, cookie)
    return sessionOf(undefined)
  })
}
