import type { FastifyInstance } from 'fastify'
import {
  CALLBACK_PATH,
  CHANGE_PASSWORD_PATH,
  IMPERSONATION_PATH,
  PASSWORD_LOGIN_LIMITS,
  PASSWORD_SESSION_PATH,
  SESSION_PATH,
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
import { abilitiesOf, isFullAdministrator, isPrivilegedAccount } from '../access/policy.ts'
import { ApiProblem } from '../errors.ts'
import { filled, uuid } from '../schemas.ts'
import type { Accounts } from './accounts.ts'
import { cookieNames, cookieOptions, type Authentication } from './authentication.ts'
import { SignInCancelled, type OidcSignIn, type PendingSignIn } from './oidc.ts'
import { createPasswordRateLimiter, type PasswordRateLimiter } from './password.ts'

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
    const abilities = abilitiesOf((await access.reader(caller?.user.id ?? null)).principal)
    if (!caller) {
      return { user: null, abilities, oidcEnabled: signIn !== null }
    }
    const { id, name, username, email, givenName, avatar } = caller.user
    const base: Session = {
      user: { id, name, username, email: email ?? null, givenName, ...(avatar && { avatar }) },
      abilities,
      oidcEnabled: signIn !== null,
      managesGroups: await access.managesGroups(id),
    }
    if (caller.via === 'token') return { ...base, permissions: caller.permissions }
    return caller.impersonator
      ? { ...base, impersonator: { id: caller.impersonator.id, name: caller.impersonator.name, username: caller.impersonator.username } }
      : base
  }

  app.get<{ Querystring: { returnTo?: string } }>(
    SIGN_IN_PATH,
    { schema: { querystring: { type: 'object', additionalProperties: false, properties: { returnTo: { type: 'string', maxLength: 2048 } } } } },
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

  app.get(CALLBACK_PATH, async (request, reply) => {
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
      if (previous) await accounts.endSession(previous)
      const session = await accounts.startSession(user.id)
      await writeAudit(db, actorFromRequest(request, user.id), {
        action: 'auth.login',
        targetType: 'User',
        targetId: user.id,
        after: { method: 'oidc', created: user.created },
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

      const user = await accounts.authenticatePassword(username, password)
      if (!user) {
        limiter.recordFailure(clientIp, username)
        request.log.warn({ login: username, ip: clientIp }, 'Password sign-in failed')
        await writeAudit(db, actorFromRequest(request, null), {
          action: 'auth.login_fail',
          targetType: 'User',
          after: { login: username.trim().toLowerCase() },
        })
        throw new ApiProblem('invalidCredentials')
      }

      limiter.recordSuccess(username)
      const previous = authn.sessionToken(request)
      if (previous) await accounts.endSession(previous)
      const started = await accounts.startSession(user.id)
      request.log.info({ user: user.id, username: user.username, ip: clientIp }, 'Password sign-in succeeded')
      await writeAudit(db, actorFromRequest(request, user.id), {
        action: 'auth.login',
        targetType: 'User',
        targetId: user.id,
        after: { method: 'password' },
      })
      reply.setCookie(SESSION_COOKIE, started.token, { ...cookie, expires: started.expires })
      return sessionOf({ via: 'session', user })
    },
  )

  app.post<{ Body: { currentPassword: string; newPassword: string } }>(
    CHANGE_PASSWORD_PATH,
    {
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
      const valid = await accounts.verifyUserPassword(caller.user.id, request.body.currentPassword)
      if (!valid) {
        limiter.recordFailure(clientIp, rateKey)
        await writeAudit(db, actorFromRequest(request, caller.user.id), {
          action: 'auth.login_fail',
          targetType: 'User',
          targetId: caller.user.id,
          after: { reason: 'password_change_invalid_current' },
        })
        throw new ApiProblem('invalidCredentials', { detail: 'Current password is incorrect.' })
      }
      limiter.recordSuccess(rateKey)
      await accounts.setPassword({ userId: caller.user.id, username: caller.user.username, password: request.body.newPassword })
      const currentToken = authn.sessionToken(request)
      await accounts.revokeUserSessions(caller.user.id, { exceptToken: currentToken })
      onUserSessionsRevoked?.(caller.user.id)
      await writeAudit(db, actorFromRequest(request, caller.user.id), {
        action: 'auth.password_change',
        targetType: 'User',
        targetId: caller.user.id,
      })
      return { ok: true }
    },
  )

  app.get(SESSION_PATH, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    return sessionOf(await authn.caller(request))
  })

  app.put<{ Body: ImpersonationRequest }>(
    IMPERSONATION_PATH,
    { schema: { body: { type: 'object', required: ['userId'], additionalProperties: false, properties: { userId: uuid } } } },
    async (request, reply): Promise<Session> => {
      reply.header('Cache-Control', 'no-store')
      const caller = await authn.requireSession(request)
      const me = caller.impersonator ?? caller.user
      const actorReader = await access.reader(me.id)
      authorize(actorReader, 'user.impersonate')
      const token = authn.sessionToken(request)!
      if (request.body.userId === me.id) {
        await accounts.stopActing(token)
        if (caller.impersonator) {
          await writeAudit(db, actorFromRequest(request, me.id), {
            action: 'auth.impersonate_stop',
            targetType: 'User',
            targetId: caller.user.id,
          })
        }
        return sessionOf({ via: 'session', user: me })
      }
      // Delegated `user.impersonate` holders cannot impersonate Full Admins or privileged admin accounts.
      if (!isFullAdministrator(actorReader.tree, actorReader.principal)) {
        const targetReader = await access.reader(request.body.userId)
        if (isPrivilegedAccount(targetReader.tree, targetReader.principal)) {
          throw new ApiProblem('forbidden', { detail: 'Only full administrators may impersonate privileged accounts.' })
        }
      }
      const acting = await accounts.actAs(token, request.body.userId)
      if (!acting) throw new ApiProblem('personNotFound')
      request.log.info({ impersonator: me.username, impersonated: acting.username }, 'Impersonation started')
      await writeAudit(db, actorFromRequest(request, me.id), {
        action: 'auth.impersonate_start',
        targetType: 'User',
        targetId: acting.id,
        after: { targetUsername: acting.username },
      })
      return sessionOf({ via: 'session', user: acting, impersonator: me })
    },
  )

  app.delete(IMPERSONATION_PATH, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    const caller = await authn.requireSession(request)
    const me = caller.impersonator ?? caller.user
    await accounts.stopActing(authn.sessionToken(request)!)
    if (caller.impersonator) {
      request.log.info({ impersonator: me.username, impersonated: caller.user.username }, 'Impersonation stopped')
      await writeAudit(db, actorFromRequest(request, me.id), {
        action: 'auth.impersonate_stop',
        targetType: 'User',
        targetId: caller.user.id,
      })
    }
    return sessionOf({ via: 'session', user: me })
  })

  app.delete(SESSION_PATH, async (request, reply): Promise<Session> => {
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
    return {
      user: null,
      abilities: abilitiesOf((await access.reader(null)).principal),
      oidcEnabled: signIn !== null,
    }
  })
}
