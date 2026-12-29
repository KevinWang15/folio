import type { FastifyReply, FastifyRequest } from 'fastify'
import type { User } from '#shared/session.ts'
import { grants, type Permission, type TokenPermissions } from '#shared/tokens.ts'
import { ApiProblem } from '../errors.ts'
import type { TokenRepository } from '../tokens/repository.ts'
import { isWellFormed } from '../tokens/secret.ts'
import type { Accounts } from './accounts.ts'

export interface SignedInUser extends User {
  id: string
}

export function cookieNames(secure: boolean) {
  const prefix = secure ? '__Host-' : ''
  return {
    session: `${prefix}folio_session`,
    signIn: `${prefix}folio_sign_in`,
    shareSession: `${prefix}folio_share`,
  }
}

export function cookieOptions(secure: boolean) {
  return { path: '/', httpOnly: true, sameSite: 'lax', secure } as const
}

function hasSetCookie(header: string | number | string[] | undefined, name: string): boolean {
  if (header === undefined) return false
  const entries = Array.isArray(header) ? header : [String(header)]
  const prefix = `${name}=`
  return entries.some(entry => entry.startsWith(prefix))
}

type Caller =
  | { via: 'session'; user: SignedInUser; impersonator?: SignedInUser }
  /** A personal access token, sent as a Bearer header or used through a session made from it. */
  | { via: 'token'; user: SignedInUser; permissions: TokenPermissions; tokenId: string; tokenExpiresAt?: Date | null }

export interface Authentication {
  sessionToken(request: FastifyRequest): string | undefined
  caller(request: FastifyRequest): Promise<Caller | undefined>
  callerFromCookieHeader(cookieHeader: string | undefined): Promise<Caller | undefined>
  require(request: FastifyRequest, permission: Permission): Promise<SignedInUser>
  reader(request: FastifyRequest, permission?: Permission): Promise<SignedInUser | null>
  requireSession(request: FastifyRequest): Promise<Extract<Caller, { via: 'session' }>>
  applyRenewedSessionCookie(request: FastifyRequest, reply: FastifyReply): void
}

export function bearerChallenge(params: Record<string, string> = {}) {
  const quoted = Object.entries({ realm: 'Folio', ...params }).map(([name, value]) => `${name}="${value}"`)
  return { 'WWW-Authenticate': `Bearer ${quoted.join(', ')}` }
}

const BEARER = /^Bearer +(\S+)$/i

function parseCookieHeader(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim())
      } catch {
        return undefined
      }
    }
  }
  return undefined
}

export function createAuthentication({ accounts, tokens, secure, mayImpersonate }: {
  accounts: Accounts
  tokens: TokenRepository
  secure: boolean
  mayImpersonate: (userId: string) => Promise<boolean>
}): Authentication {
  const { session } = cookieNames(secure)
  const cookie = cookieOptions(secure)
  const sessionToken = (request: FastifyRequest) => request.cookies[session]
  const renewals = new WeakMap<FastifyRequest, { token: string; expires: Date }>()

  async function resolveSessionToken(token: string | undefined, request?: FastifyRequest): Promise<Caller | undefined> {
    if (!token) return undefined
    const found = await accounts.findSession(token)
    if (!found) return undefined
    if (request && found.renewed) renewals.set(request, { token, expires: found.expires })
    if (found.token) return { via: 'token', user: found.user, permissions: found.token.permissions, tokenId: found.token.id }
    if (found.actingAs) {
      if (await mayImpersonate(found.user.id)) {
        return { via: 'session', user: found.actingAs, impersonator: found.user }
      }
      // CAS-clear stale impersonation so re-granting `user.impersonate` later cannot resurrect it.
      await accounts.clearActingAsIf(token, found.actingAs.id)
    }
    return { via: 'session', user: found.user }
  }

  async function identify(request: FastifyRequest): Promise<Caller | undefined> {
    const authorization = request.headers.authorization
    if (authorization === undefined) {
      return resolveSessionToken(sessionToken(request), request)
    }
    const secret = BEARER.exec(authorization)?.[1]
    const holder = secret !== undefined && isWellFormed(secret) ? await tokens.find(secret) : undefined
    if (!holder) {
      throw new ApiProblem('tokenInvalid', {
        headers: bearerChallenge({ error: 'invalid_token', error_description: 'The access token is not valid' }),
      })
    }
    if (holder.expired) {
      throw new ApiProblem('tokenExpired', {
        headers: bearerChallenge({ error: 'invalid_token', error_description: 'The access token has expired' }),
      })
    }
    return { via: 'token', user: holder.user, permissions: holder.permissions, tokenId: holder.tokenId, tokenExpiresAt: holder.expiresAt }
  }

  const callers = new WeakMap<FastifyRequest, Promise<Caller | undefined>>()
  function caller(request: FastifyRequest) {
    let found = callers.get(request)
    if (!found) {
      found = identify(request)
      callers.set(request, found)
    }
    return found
  }

  async function signedIn(request: FastifyRequest): Promise<Caller> {
    const found = await caller(request)
    if (!found) throw new ApiProblem('signInRequired', { headers: bearerChallenge() })
    return found
  }

  function permitted(found: Caller, permission: Permission | undefined): SignedInUser {
    if (permission && found.via === 'token' && !grants(found.permissions, permission)) {
      throw new ApiProblem('missingPermission', {
        detail: permission,
        headers: bearerChallenge({ error: 'insufficient_scope', scope: permission }),
      })
    }
    return found.user
  }

  return {
    sessionToken,
    caller,
    callerFromCookieHeader(cookieHeader) {
      return resolveSessionToken(parseCookieHeader(cookieHeader, session))
    },
    async require(request, permission) {
      return permitted(await signedIn(request), permission)
    },
    async reader(request, permission) {
      const found = await caller(request)
      return found ? permitted(found, permission) : null
    },
    async requireSession(request) {
      const found = await signedIn(request)
      if (found.via === 'token') throw new ApiProblem('sessionRequired')
      return found
    },
    applyRenewedSessionCookie(request, reply) {
      const renewed = renewals.get(request)
      if (!renewed) return
      if (hasSetCookie(reply.getHeader('set-cookie'), session)) return
      if (/\bpublic\b/i.test(String(reply.getHeader('cache-control') ?? ''))) return
      reply.setCookie(session, renewed.token, { ...cookie, expires: renewed.expires })
    },
  }
}
