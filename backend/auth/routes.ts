import type { FastifyInstance } from 'fastify'
import {
  CALLBACK_PATH,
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
import type { Access } from '../access/access.ts'
import { authorize } from '../access/authorize.ts'
import { abilitiesOf } from '../access/policy.ts'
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
  const url = new URL(value, SITE)
  return url.origin === SITE.origin ? `${url.pathname}${url.search}` : undefined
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
    accounts,
    signIn,
    secure,
    passwordRateLimiter,
    authn,
    access,
    prefix,
    aiConfigured,
  }: {
    accounts: Accounts
    signIn: OidcSignIn | null
    secure: boolean
    passwordRateLimiter?: PasswordRateLimiter
    authn: Authentication
    access: Access
    prefix: string
    aiConfigured: boolean
  },
) {
  const { session: SESSION_COOKIE, signIn: SIGN_IN_COOKIE } = cookieNames(secure)
  const page = (path: string) => `${prefix}${path}`
  const cookie = cookieOptions(secure)
  const limiter = passwordRateLimiter ?? createPasswordRateLimiter()

  async function sessionOf(caller: Awaited<ReturnType<Authentication['caller']>>): Promise<Session> {
    const abilities = abilitiesOf((await access.reader(caller?.user.id ?? null)).principal)
    if (!caller) {
      return { user: null, abilities, oidcEnabled: signIn !== null, aiConfigured }
    }
    const { id, name, username, email, givenName, avatar } = caller.user
    const base: Session = {
      user: { id, name, username, email: email ?? null, givenName, ...(avatar && { avatar }) },
      abilities,
      oidcEnabled: signIn !== null,
      aiConfigured,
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
        throw new ApiProblem('invalidCredentials')
      }

      limiter.recordSuccess(username)
      const previous = authn.sessionToken(request)
      if (previous) await accounts.endSession(previous)
      const started = await accounts.startSession(user.id)
      reply.setCookie(SESSION_COOKIE, started.token, { ...cookie, expires: started.expires })
      return sessionOf({ via: 'session', user })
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
      authorize(await access.reader(me.id), 'user.impersonate')
      const token = authn.sessionToken(request)!
      if (request.body.userId === me.id) {
        await accounts.stopActing(token)
        return sessionOf({ via: 'session', user: me })
      }
      const acting = await accounts.actAs(token, request.body.userId)
      if (!acting) throw new ApiProblem('personNotFound')
      request.log.info({ impersonator: me.username, impersonated: acting.username }, 'Impersonation started')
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
    }
    return sessionOf({ via: 'session', user: me })
  })

  app.delete(SESSION_PATH, async (request, reply): Promise<Session> => {
    reply.header('Cache-Control', 'no-store')
    const token = authn.sessionToken(request)
    if (token) await accounts.endSession(token)
    reply.clearCookie(SESSION_COOKIE, cookie)
    return {
      user: null,
      abilities: abilitiesOf((await access.reader(null)).principal),
      oidcEnabled: signIn !== null,
      aiConfigured,
    }
  })
}
