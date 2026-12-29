import type { FastifyInstance, FastifyRequest } from 'fastify'
import { HELP_PATH, LLMS_FULL_PATH, LLMS_PATH } from '#shared/help.ts'
import { MCP_PATH } from '#shared/tokens.ts'
import { ApiProblem } from '../errors.ts'
import { bearerChallenge, type Authentication } from './authentication.ts'

type RouteAccessPolicy =
  | { kind: 'public' }
  | { kind: 'reader' }
  | { kind: 'authenticated'; allowImpersonation?: boolean }
  | { kind: 'session'; allowImpersonation?: boolean }

export interface RegisteredRouteRecord {
  method: string
  url: string
  policy: RouteAccessPolicy
}

export const routeAccess = {
  public: () => ({ access: { kind: 'public' } satisfies RouteAccessPolicy }),
  reader: () => ({ access: { kind: 'reader' } satisfies RouteAccessPolicy }),
  authenticated: (options?: { allowImpersonation?: boolean }) => ({
    access: {
      kind: 'authenticated',
      ...(options?.allowImpersonation !== undefined && { allowImpersonation: options.allowImpersonation }),
    } satisfies RouteAccessPolicy,
  }),
  session: (options?: { allowImpersonation?: boolean }) => ({
    access: {
      kind: 'session',
      ...(options?.allowImpersonation !== undefined && { allowImpersonation: options.allowImpersonation }),
    } satisfies RouteAccessPolicy,
  }),
} as const

function needsPolicy(path: string): boolean {
  return (
    path.startsWith('/api/')
    || path === '/api'
    || path === MCP_PATH
    || path.startsWith('/oauth/')
    || path === '/health'
    || path === LLMS_PATH
    || path === LLMS_FULL_PATH
    || path === HELP_PATH
    || path === `${HELP_PATH}/*`
  )
}

/**
 * Registers fail-closed declarative route authorization:
 * - Throws at boot if any `/api/*`, `/mcp`, `/oauth/*`, `/health`, `/llms.txt`, `/llms-full.txt`,
 *   `/help` or `/help/*` route omits `config: routeAccess.*`.
 * - Enforces `authenticated` and `session` (plus `allowImpersonation: false`) centrally
 *   in a `preHandler` before route handlers run.
 */
export function registerRouteAuthz(
  scope: FastifyInstance,
  authn: Authentication,
  prefix: string,
): { getRegisteredRoutes(): RegisteredRouteRecord[] } {
  const registered: RegisteredRouteRecord[] = []

  scope.addHook('onRoute', routeOptions => {
    const rawUrl = routeOptions.url
    const stripped = prefix && rawUrl.startsWith(prefix) ? rawUrl.slice(prefix.length) || '/' : rawUrl
    if (!needsPolicy(stripped)) return

    const methods = Array.isArray(routeOptions.method) ? routeOptions.method : [routeOptions.method]
    const nonHeadMethods = methods.filter(m => m !== 'HEAD')
    if (nonHeadMethods.length === 0) return

    const cfg = routeOptions.config as { access?: RouteAccessPolicy } | undefined
    const policy = cfg?.access
    if (!policy) {
      throw new Error(`Route ${nonHeadMethods.join(',')} ${stripped} must declare config: routeAccess.*`)
    }

    for (const method of nonHeadMethods) {
      registered.push({ method, url: stripped, policy })
    }

    if (policy.kind === 'authenticated' || policy.kind === 'session') {
      const guard = async (request: FastifyRequest) => {
        const caller = await authn.caller(request)
        if (!caller) {
          throw new ApiProblem('signInRequired', { headers: bearerChallenge() })
        }
        if (policy.kind === 'session' && caller.via === 'token') {
          throw new ApiProblem('sessionRequired')
        }
        if (policy.allowImpersonation === false && caller.via === 'session' && caller.impersonator) {
          throw new ApiProblem('forbidden', { detail: 'This action is not allowed while impersonating another user.' })
        }
      }
      const existing = routeOptions.preHandler
      routeOptions.preHandler = existing
        ? Array.isArray(existing)
          ? [guard, ...existing]
          : [guard, existing]
        : [guard]
    }
  })

  return {
    getRegisteredRoutes: () => [...registered],
  }
}
