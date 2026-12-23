/**
 * Local development OpenID Connect (OIDC) provider for testing Folio SSO end-to-end
 * without an external identity provider. Serves standard OIDC discovery, JWKS,
 * account-picker authorization screen, and PKCE authorization_code token exchange.
 */
import '../../backend/env.ts'
import { createHash, createSign, generateKeyPairSync, randomBytes } from 'node:crypto'
import Fastify from 'fastify'
import { readAuthConfig } from '../../backend/config.ts'

interface DemoIdentity {
  oid: string
  username: string
  name: string
  givenName: string
  email: string
  roleLabel: string
}

const TENANT_ID = '4f011000-0000-4000-8000-000000000001'

export const DEMO_OIDC_USERS: readonly DemoIdentity[] = [
  { oid: '4f011000-0000-4000-8000-000000000101', username: 'ada', name: 'Ada Lovelace', givenName: 'Ada', email: 'ada@folio.local', roleLabel: 'Full Admin' },
  { oid: '4f011000-0000-4000-8000-000000000102', username: 'linus', name: 'Linus Chen', givenName: 'Linus', email: 'linus@folio.local', roleLabel: 'Engineering Editor' },
  { oid: '4f011000-0000-4000-8000-000000000103', username: 'mei', name: 'Mei Zhang', givenName: 'Mei', email: 'mei@folio.local', roleLabel: 'Product Reviewer' },
  { oid: '4f011000-0000-4000-8000-000000000104', username: 'sam', name: 'Sam Rivera', givenName: 'Sam', email: 'sam@folio.local', roleLabel: 'Member' },
]

function base64url(input: Buffer | string): string {
  return Buffer.from(input).toString('base64url')
}

function escapeHtml(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;')
}

const auth = readAuthConfig()
if (!auth || auth.issuer.protocol !== 'http:' || !['127.0.0.1', 'localhost'].includes(auth.issuer.hostname)) {
  console.log('Mock OIDC skipped: AUTH_ISSUER is not a local http://127.0.0.1 address.')
  process.exit(0)
}

const { privateKey, publicKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
const jwk = { ...publicKey.export({ format: 'jwk' }), kid: 'folio-dev-rsa-1', use: 'sig', alg: 'RS256' }

function signJwt(payload: Record<string, unknown>): string {
  const header = base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT', kid: jwk.kid }))
  const body = base64url(JSON.stringify(payload))
  const data = `${header}.${body}`
  const sig = createSign('RSA-SHA256').update(data).sign(privateKey)
  return `${data}.${sig.toString('base64url')}`
}

interface IssuedCode {
  user: DemoIdentity
  nonce: string
  codeChallenge: string
  redirectUri: string
  expiresAt: number
}

const codes = new Map<string, IssuedCode>()
const issuerBase = auth.issuer.href.replace(/\/+$/, '')
const basePath = auth.issuer.pathname.replace(/\/+$/, '')

const app = Fastify({ logger: false })

app.addContentTypeParser('application/x-www-form-urlencoded', { parseAs: 'string' }, (_req, body, done) => {
  done(null, Object.fromEntries(new URLSearchParams(body as string)))
})

app.get(`${basePath}/.well-known/openid-configuration`, async () => ({
  issuer: issuerBase,
  authorization_endpoint: `${issuerBase}/authorize`,
  token_endpoint: `${issuerBase}/token`,
  jwks_uri: `${issuerBase}/jwks`,
  response_types_supported: ['code'],
  subject_types_supported: ['public'],
  id_token_signing_alg_values_supported: ['RS256'],
  code_challenge_methods_supported: ['S256'],
}))

app.get(`${basePath}/jwks`, async () => ({ keys: [jwk] }))

app.get<{
  Querystring: {
    client_id?: string
    redirect_uri?: string
    state?: string
    nonce?: string
    code_challenge?: string
    login_hint?: string
  }
}>(`${basePath}/authorize`, async (request, reply) => {
  const { client_id, redirect_uri, state = '', nonce = '', code_challenge = '' } = request.query
  if (!redirect_uri || client_id !== auth.clientId || redirect_uri !== auth.redirectUri.href) {
    return reply.status(400).type('text/plain').send('Invalid client_id or redirect_uri')
  }

  const rows = DEMO_OIDC_USERS.map(user => `
    <form method="POST" action="${escapeHtml(`${basePath}/authorize`)}" style="margin:0">
      <input type="hidden" name="oid" value="${escapeHtml(user.oid)}" />
      <input type="hidden" name="state" value="${escapeHtml(state)}" />
      <input type="hidden" name="nonce" value="${escapeHtml(nonce)}" />
      <input type="hidden" name="code_challenge" value="${escapeHtml(code_challenge)}" />
      <input type="hidden" name="redirect_uri" value="${escapeHtml(redirect_uri)}" />
      <button type="submit" style="width:100%;text-align:left;padding:12px 14px;border:1px solid #d4d4d8;border-radius:10px;background:#fff;cursor:pointer;display:flex;justify-content:space-between;align-items:center;font-family:inherit">
        <span>
          <strong style="display:block;font-size:14px;color:#18181b">${escapeHtml(user.name)}</strong>
          <span style="font-size:12px;color:#71717a">${escapeHtml(user.email)} (@${escapeHtml(user.username)})</span>
        </span>
        <span style="font-size:11px;padding:2px 8px;border-radius:999px;background:#eef2ff;color:#4338ca;font-weight:600">${escapeHtml(user.roleLabel)}</span>
      </button>
    </form>
  `).join('\n')

  const cancelUrl = new URL(redirect_uri)
  cancelUrl.searchParams.set('error', 'access_denied')
  cancelUrl.searchParams.set('state', state)

  return reply.type('text/html; charset=utf-8').send(`<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Folio Dev SSO</title></head>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#f4f4f5;font-family:system-ui,-apple-system,sans-serif">
  <main style="width:min(420px,92vw);background:#fff;border:1px solid #e4e4e7;border-radius:14px;padding:24px;box-shadow:0 12px 32px rgba(0,0,0,0.08)">
    <div style="font-size:12px;text-transform:uppercase;letter-spacing:.08em;color:#6366f1;font-weight:700">Development SSO Provider</div>
    <h1 style="margin:6px 0 4px;font-size:20px;color:#18181b">Sign in to Folio</h1>
    <p style="margin:0 0 18px;font-size:13px;color:#52525b">Choose a local test identity to complete OIDC PKCE sign-in.</p>
    <div style="display:grid;gap:10px">${rows}</div>
    <div style="margin-top:16px;text-align:right"><a href="${escapeHtml(cancelUrl.href)}" style="font-size:13px;color:#71717a;text-decoration:none">Cancel</a></div>
  </main>
</body>
</html>`)
})

app.post<{
  Body: { oid?: string; state?: string; nonce?: string; code_challenge?: string; redirect_uri?: string }
}>(`${basePath}/authorize`, async (request, reply) => {
  const { oid, state = '', nonce = '', code_challenge = '', redirect_uri = '' } = request.body
  const user = DEMO_OIDC_USERS.find(u => u.oid === oid)
  if (!user || redirect_uri !== auth.redirectUri.href) {
    return reply.status(400).type('text/plain').send('Invalid user or redirect_uri')
  }
  const code = randomBytes(24).toString('base64url')
  codes.set(code, { user, nonce, codeChallenge: code_challenge, redirectUri: redirect_uri, expiresAt: Date.now() + 120_000 })
  const dest = new URL(redirect_uri)
  dest.searchParams.set('code', code)
  dest.searchParams.set('state', state)
  return reply.redirect(dest.href)
})

app.post<{
  Body: { code?: string; code_verifier?: string; redirect_uri?: string; client_id?: string; client_secret?: string }
}>(`${basePath}/token`, async (request, reply) => {
  const authHeader = request.headers.authorization
  let clientId = request.body.client_id
  let clientSecret = request.body.client_secret
  if (authHeader?.startsWith('Basic ')) {
    const decoded = Buffer.from(authHeader.slice(6), 'base64').toString('utf8')
    const sep = decoded.indexOf(':')
    if (sep >= 0) {
      clientId = decodeURIComponent(decoded.slice(0, sep))
      clientSecret = decodeURIComponent(decoded.slice(sep + 1))
    }
  }
  if (clientId !== auth.clientId || clientSecret !== auth.clientSecret) {
    return reply.status(401).send({ error: 'invalid_client' })
  }
  const entry = request.body.code ? codes.get(request.body.code) : undefined
  if (request.body.code) codes.delete(request.body.code)
  if (!entry || entry.expiresAt < Date.now() || entry.redirectUri !== request.body.redirect_uri) {
    return reply.status(400).send({ error: 'invalid_grant' })
  }
  if (entry.codeChallenge) {
    const computed = createHash('sha256').update(request.body.code_verifier ?? '').digest('base64url')
    if (computed !== entry.codeChallenge) {
      return reply.status(400).send({ error: 'invalid_grant', error_description: 'PKCE verification failed' })
    }
  }
  const now = Math.floor(Date.now() / 1000)
  const idToken = signJwt({
    iss: issuerBase,
    sub: entry.user.oid,
    aud: auth.clientId,
    exp: now + 3600,
    iat: now,
    nonce: entry.nonce,
    tid: TENANT_ID,
    oid: entry.user.oid,
    name: entry.user.name,
    given_name: entry.user.givenName,
    preferred_username: entry.user.username,
    email: entry.user.email,
  })
  return {
    access_token: randomBytes(24).toString('base64url'),
    token_type: 'Bearer',
    expires_in: 3600,
    id_token: idToken,
  }
})

const port = Number(auth.issuer.port || 3010)
const address = await app.listen({ host: auth.issuer.hostname, port })
console.log(`Mock OIDC IdP listening at ${address}${basePath}`)
