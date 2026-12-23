import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify'
import type { ErrorAnswer } from '#shared/errors.ts'
import { bearerChallenge, type Authentication } from '../auth/authentication.ts'
import { ApiProblem } from '../errors.ts'
import { ApiFailure, createMcpServer, type ApiCaller } from './server.ts'

const MCP_PATH = '/mcp'

function toWebRequest(request: FastifyRequest, origin: string): Request {
  const headers = new Headers()
  for (const [name, value] of Object.entries(request.headers)) {
    if (value !== undefined) headers.set(name, Array.isArray(value) ? value.join(', ') : String(value))
  }
  return new Request(new URL(request.url, origin), { method: request.method, headers })
}

export function mcpRoutes(
  app: FastifyInstance,
  { site, prefix, version, authn }: { site: string; prefix: string; version: string; authn: Authentication },
) {
  const { origin } = new URL(site)

  app.post(MCP_PATH, { bodyLimit: 512 * 1024 }, async (request: FastifyRequest, reply: FastifyReply) => {
    // Require valid authentication at the transport boundary (PAT or session cookie).
    // CSRF (Origin / Sec-Fetch-Site / Referer) for cookie-authenticated POST /mcp is enforced in app.ts onRequest.
    const caller = await authn.caller(request)
    if (!caller) {
      throw new ApiProblem('signInRequired', { headers: bearerChallenge() })
    }

    const { authorization, cookie } = request.headers
    const ua = request.headers['user-agent']
    const api: ApiCaller = async (method, path, json) => {
      const headers: Record<string, string> = {}
      if (typeof ua === 'string') headers['user-agent'] = ua
      if (authorization) headers.authorization = authorization
      else if (cookie) {
        headers.cookie = cookie
        headers.origin = origin
      }
      const res = await app.inject({
        method,
        url: `${prefix}${path}`,
        remoteAddress: request.ip,
        headers,
        ...(json && { payload: json }),
      })
      if (res.statusCode >= 400) throw new ApiFailure(res.statusCode, res.json<ErrorAnswer>())
      return (res.statusCode === 204 ? undefined : res.json()) as never
    }
    const server = createMcpServer({ api, site, version })
    const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true })
    try {
      await server.connect(transport)
      const response = await transport.handleRequest(toWebRequest(request, origin), { parsedBody: request.body })
      return reply
        .status(response.status)
        .headers(Object.fromEntries(response.headers))
        .send(response.body ? await response.text() : null)
    } finally {
      await server.close()
    }
  })

  app.route({
    method: ['GET', 'DELETE'],
    url: MCP_PATH,
    handler: (_request, reply) =>
      reply.status(405).header('Allow', 'POST').send({ code: 'invalidInput', error: 'Method Not Allowed' } satisfies ErrorAnswer),
  })
}
