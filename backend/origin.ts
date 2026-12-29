import type { IncomingMessage } from 'node:http'
import type { TLSSocket } from 'node:tls'
import proxyAddr from '@fastify/proxy-addr'
import type { Config } from './config.ts'

/** Which peers may set `X-Forwarded-*`, from the same `trustProxy` setting Fastify uses. */
export type ProxyTrust = (address: string, hop: number) => boolean

export function proxyTrust(trustProxy: Config['trustProxy']): ProxyTrust {
  if (typeof trustProxy === 'boolean') return () => trustProxy
  return proxyAddr.compile(trustProxy)
}

/** A raw request's client address, read the way Fastify reads `request.ip`. */
export function clientAddress(req: IncomingMessage, trust: ProxyTrust): string {
  return proxyAddr(req, trust)
}

function lastEntry(header: string | string[] | undefined): string | undefined {
  const value = Array.isArray(header) ? header.at(-1) : header
  return value?.split(',').at(-1)?.trim() || undefined
}

/** The origin a raw request was sent to, with the protocol read the way Fastify reads `request.protocol`. */
export function rawRequestOrigin(req: IncomingMessage, trust: ProxyTrust): string | undefined {
  const { host } = req.headers
  if (!host) return undefined
  const remote = req.socket.remoteAddress
  const forwarded = remote !== undefined && trust(remote, 0) ? lastEntry(req.headers['x-forwarded-proto']) : undefined
  return `${forwarded ?? ((req.socket as TLSSocket).encrypted ? 'https' : 'http')}://${host}`
}

/**
 * Whether a browser page at `origin` (an Origin header, or the URL in a Referer) may call Folio:
 * the site's own origin, an APP_ORIGINS entry, or the origin the request itself was sent to.
 */
export function isAllowedOrigin(
  origin: string,
  requestOrigin: string | undefined,
  { siteOrigin, allowedOrigins }: { siteOrigin: string; allowedOrigins: readonly string[] },
): boolean {
  let parsed: string
  try {
    parsed = new URL(origin).origin
  } catch {
    return false
  }
  return parsed === siteOrigin || allowedOrigins.includes(parsed) || (requestOrigin !== undefined && parsed === requestOrigin)
}
