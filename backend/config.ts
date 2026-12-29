import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import type { AiGatewayPublicConfig } from '#shared/ai.ts'
import { CALLBACK_PATH } from '#shared/session.ts'
import { normalizeRootPrefix, type S3StorageConfig } from './attachments/storage.ts'
import { createMailer, emailAddress, type MailConfig, type Mailer } from './mail.ts'

export interface AuthConfig {
  provider: 'oidc' | 'adfs'
  issuer: URL
  clientId: string
  clientSecret: string
  redirectUri: URL
}

export interface EmbeddingsConfig {
  url: URL
  model: string
  apiKey?: string
  queryPrefix: string
  dimensions?: number
  semanticRatio: number
  minSimilarity: number
  semanticSpread: number
  distribution: { mean: number; sigma: number }
  queryTimeoutMs: number
}

export interface Config {
  port: number
  host: string
  basePath: string
  databaseUrl: string
  meilisearch: { url: string; apiKey: string; index: string } | null
  auth: AuthConfig | null
  /** Set whenever mail is configured. Sign-up links and document invitations go through it. */
  mailer?: Mailer
  /** Public self-service sign-up. It needs `mailer`. */
  signupEnabled: boolean
  site: string
  allowedOrigins: string[]
  attachmentsDir: string
  attachmentsS3?: S3StorageConfig
  embeddings?: EmbeddingsConfig
  /** A public browser-direct LLM gateway (no secrets). Browsers connect with the user's own stored key. */
  aiGateway?: AiGatewayPublicConfig
  /** Fastify's `trustProxy`: which proxies may set `X-Forwarded-*`. */
  trustProxy: boolean | string | string[]
  /** Zero-data Web Push desktop notifications; enabled unless WEB_PUSH_ENABLED=false. */
  webPushEnabled: boolean
  /** The build's commit, from APP_COMMIT. */
  commit: string
  production: boolean
}

const BASE_PATH_RE = /^\/[A-Za-z0-9/_-]*$/

function normalizeBasePath(raw: string | undefined): string {
  const trimmed = (raw ?? '/').trim()
  if (!trimmed || trimmed === '/') return ''
  const normalized = `/${trimmed.replace(/^\/+|\/+$/g, '')}`
  if (!BASE_PATH_RE.test(normalized) || normalized.includes('//')) {
    throw new Error(`BASE_PATH contains invalid characters: ${raw}`)
  }
  return normalized
}

function parseUrl(name: string, raw: string): URL {
  if (!URL.canParse(raw)) throw new Error(`${name} must be a valid URL`)
  const parsed = new URL(raw)
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`${name} must use http: or https:`)
  }
  return parsed
}

function readSecret(name: string, inlineRaw: string | undefined, fileRaw: string | undefined): string | undefined {
  const inline = inlineRaw?.trim()
  const file = fileRaw?.trim()
  if (inline && file) {
    throw new Error(`Set either ${name} or ${name}_FILE, not both`)
  }
  if (file) {
    const content = readFileSync(file, 'utf8').trim()
    if (!content) throw new Error(`${name}_FILE (${file}) is empty`)
    return content
  }
  return inline || undefined
}

function unitFloat(name: string, fallback: number): number {
  const raw = process.env[name]?.trim()
  if (!raw) return fallback
  const value = Number(raw)
  if (!Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${name} must be a number between 0 and 1`)
  }
  return value
}

export function readAuthConfig(): AuthConfig | null {
  const issuerRaw = process.env.AUTH_ISSUER?.trim()
  const clientId = process.env.AUTH_CLIENT_ID?.trim()
  const clientSecret = readSecret('AUTH_CLIENT_SECRET', process.env.AUTH_CLIENT_SECRET, process.env.AUTH_CLIENT_SECRET_FILE)
  const redirectRaw = process.env.AUTH_REDIRECT_URI?.trim()

  if (!issuerRaw && !clientId && !clientSecret && !redirectRaw) {
    return null
  }
  if (!issuerRaw || !clientId || !clientSecret || !redirectRaw) {
    throw new Error('AUTH_ISSUER, AUTH_CLIENT_ID, AUTH_CLIENT_SECRET (or AUTH_CLIENT_SECRET_FILE), and AUTH_REDIRECT_URI must all be set together')
  }
  const providerRaw = (process.env.AUTH_PROVIDER ?? 'oidc').trim()
  if (providerRaw !== 'oidc' && providerRaw !== 'adfs') {
    throw new Error('AUTH_PROVIDER must be oidc or adfs')
  }
  const issuer = parseUrl('AUTH_ISSUER', issuerRaw)
  const redirectUri = parseUrl('AUTH_REDIRECT_URI', redirectRaw)
  if (issuer.username || issuer.password || issuer.search || issuer.hash) {
    throw new Error('AUTH_ISSUER must not contain credentials, query parameters, or fragments')
  }
  if (process.env.NODE_ENV === 'production' && process.env.ALLOW_INSECURE_OIDC !== 'true') {
    if (issuer.protocol !== 'https:' || redirectUri.protocol !== 'https:') {
      throw new Error('AUTH_ISSUER and AUTH_REDIRECT_URI must use https: in production')
    }
  }
  return { provider: providerRaw, issuer, clientId, clientSecret, redirectUri }
}

/**
 * Returns the documented asymmetric retrieval query prefix for well-known multilingual
 * embedding families when `EMBEDDINGS_QUERY_PREFIX` is not explicitly configured.
 */
export function defaultQueryPrefixForModel(model: string): string {
  const lower = model.toLowerCase()
  if (lower.includes('qwen3-embedding')) {
    return 'Instruct: Given a search query, retrieve relevant passages in any language that answer the query\nQuery: '
  }
  if (/(?:^|[/._-])e5(?:$|[/._-])|multilingual-e5/.test(lower)) {
    return 'query: '
  }
  return ''
}

export function readEmbeddingsConfig(): EmbeddingsConfig | undefined {
  const rawUrl = process.env.EMBEDDINGS_URL?.trim()
  const model = process.env.EMBEDDINGS_MODEL?.trim()
  const apiKey = readSecret('EMBEDDINGS_API_KEY', process.env.EMBEDDINGS_API_KEY, process.env.EMBEDDINGS_API_KEY_FILE)
  if (!rawUrl && !model) return undefined
  if (!rawUrl || !model) throw new Error('EMBEDDINGS_URL and EMBEDDINGS_MODEL must be set together')
  const url = parseUrl('EMBEDDINGS_URL', rawUrl)
  if (process.env.NODE_ENV === 'production' && apiKey && url.protocol !== 'https:') {
    throw new Error('EMBEDDINGS_URL must use https: in production when EMBEDDINGS_API_KEY is set')
  }
  const dimRaw = process.env.EMBEDDINGS_DIMENSIONS?.trim()
  const dimensions = dimRaw ? Number(dimRaw) : undefined
  if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions < 1)) {
    throw new Error('EMBEDDINGS_DIMENSIONS must be a positive integer')
  }
  const queryTimeoutMs = Number(process.env.EMBEDDINGS_QUERY_TIMEOUT_MS?.trim() || 4000)
  if (!Number.isInteger(queryTimeoutMs) || queryTimeoutMs < 500) {
    throw new Error('EMBEDDINGS_QUERY_TIMEOUT_MS must be an integer of at least 500')
  }
  const mean = unitFloat('EMBEDDINGS_DIST_MEAN', 0.72)
  const sigma = unitFloat('EMBEDDINGS_DIST_SIGMA', 0.06)
  if (sigma === 0) throw new Error('EMBEDDINGS_DIST_SIGMA must be greater than 0')
  const queryPrefix = process.env.EMBEDDINGS_QUERY_PREFIX !== undefined
    ? process.env.EMBEDDINGS_QUERY_PREFIX
    : defaultQueryPrefixForModel(model)
  return {
    url,
    model,
    ...(apiKey && { apiKey }),
    queryPrefix,
    ...(dimensions !== undefined && { dimensions }),
    semanticRatio: unitFloat('EMBEDDINGS_SEMANTIC_RATIO', 0.5),
    // Measured with npm run search:eval against bge-m3: 0.50 keeps every expected page and no unrelated
    // query finds anything; a spread of 0.10 cuts extra results from 1.9 to 0.3 a query.
    minSimilarity: unitFloat('EMBEDDINGS_MIN_SIMILARITY', 0.5),
    semanticSpread: unitFloat('EMBEDDINGS_SEMANTIC_SPREAD', 0.1),
    distribution: { mean, sigma },
    queryTimeoutMs,
  }
}

function readAiGatewayConfig(): AiGatewayPublicConfig | undefined {
  const rawUrl = process.env.AI_GATEWAY_URL?.trim()
  if (!rawUrl) return undefined
  parseUrl('AI_GATEWAY_URL', rawUrl)
  const models = (process.env.AI_GATEWAY_MODELS ?? '')
    .split(',')
    .map(m => m.trim())
    .filter(Boolean)
  const rawMcp = process.env.AI_GATEWAY_MCP_URL?.trim()
  if (rawMcp) parseUrl('AI_GATEWAY_MCP_URL', rawMcp)
  return {
    name: process.env.AI_GATEWAY_NAME?.trim() || 'Workspace LLM Gateway',
    url: rawUrl.replace(/\/+$/, ''),
    models,
    ...(rawMcp && { mcpUrl: rawMcp.replace(/\/+$/, '') }),
  }
}

function readTrustProxy(): boolean | string | string[] {
  const raw = process.env.TRUST_PROXY?.trim()
  if (!raw) return false
  if (raw === 'true') return true
  if (raw === 'false') return false
  const parts = raw.split(',').map(p => p.trim()).filter(Boolean)
  return parts.length > 1 ? parts : parts[0]
}

function readAllowedOrigins(): string[] {
  const raw = process.env.APP_ORIGINS?.trim()
  if (!raw) return []
  return raw
    .split(',')
    .map(part => part.trim())
    .filter(Boolean)
    .map(entry => parseUrl('APP_ORIGINS', entry).origin)
}

function readAttachmentsS3Config(): S3StorageConfig | undefined {
  const endpointRaw = process.env.ATTACHMENTS_S3_ENDPOINT?.trim()
  const bucket = process.env.ATTACHMENTS_S3_BUCKET?.trim()
  const prefixRaw = process.env.ATTACHMENTS_S3_PREFIX?.trim()
  const accessKeyId = process.env.ATTACHMENTS_S3_ACCESS_KEY_ID?.trim()
  const secretAccessKey = readSecret(
    'ATTACHMENTS_S3_SECRET_ACCESS_KEY',
    process.env.ATTACHMENTS_S3_SECRET_ACCESS_KEY,
    process.env.ATTACHMENTS_S3_SECRET_ACCESS_KEY_FILE,
  )
  if (!endpointRaw && !bucket && !prefixRaw && !accessKeyId && !secretAccessKey) return undefined
  if (!endpointRaw || !bucket || !prefixRaw || !accessKeyId || !secretAccessKey) {
    throw new Error('ATTACHMENTS_S3_ENDPOINT, ATTACHMENTS_S3_BUCKET, ATTACHMENTS_S3_PREFIX, ATTACHMENTS_S3_ACCESS_KEY_ID, and ATTACHMENTS_S3_SECRET_ACCESS_KEY must all be set together')
  }
  return {
    endpoint: parseUrl('ATTACHMENTS_S3_ENDPOINT', endpointRaw),
    region: process.env.ATTACHMENTS_S3_REGION?.trim() || 'us-east-1',
    bucket,
    rootPrefix: normalizeRootPrefix(prefixRaw),
    accessKeyId,
    secretAccessKey,
    forcePathStyle: process.env.ATTACHMENTS_S3_FORCE_PATH_STYLE?.trim() !== 'false',
  }
}

/**
 * Mail is configured by FOLIO_EMAIL (engagelab or smtp) and FOLIO_EMAIL_FROM. Public sign-up
 * (FOLIO_SIGNUP_ENABLED=true) needs mail, and in production an HTTPS site.
 */
export function readMail(site: string, env: NodeJS.ProcessEnv = process.env): { mailer?: Mailer; signupEnabled: boolean } {
  const signup = env.FOLIO_SIGNUP_ENABLED?.trim()
  if (signup && signup !== 'true' && signup !== 'false') throw new Error('FOLIO_SIGNUP_ENABLED must be true or false')
  const signupEnabled = signup === 'true'
  const config = readMailConfig(env)
  if (signupEnabled && !config) throw new Error('Public sign-up needs mail: set FOLIO_EMAIL and FOLIO_EMAIL_FROM')
  if (signupEnabled && env.NODE_ENV === 'production' && !site.startsWith('https://')) {
    throw new Error('Public sign-up requires an HTTPS site URL in production')
  }
  return { ...(config && { mailer: createMailer(config) }), signupEnabled }
}

function readMailConfig(env: NodeJS.ProcessEnv): MailConfig | undefined {
  const provider = env.FOLIO_EMAIL?.trim()
  if (!provider) return undefined
  const from = env.FOLIO_EMAIL_FROM?.trim()
  if (!from || !emailAddress.safeParse(from).success) throw new Error('Set FOLIO_EMAIL_FROM to a valid sender address')

  if (provider === 'engagelab') {
    const username = env.ENGAGE_LAB_USERNAME?.trim()
    const apiKey = env.ENGAGE_LAB_API_KEY?.trim()
    if (!username || !apiKey) throw new Error('EngageLab requires ENGAGE_LAB_USERNAME and ENGAGE_LAB_API_KEY')
    return { provider, from, username, apiKey }
  }

  if (provider !== 'smtp') throw new Error('Set FOLIO_EMAIL to smtp or engagelab')
  const host = env.FOLIO_SMTP_HOST?.trim()
  if (!host) throw new Error('Set FOLIO_SMTP_HOST')
  const security = env.FOLIO_SMTP_SECURITY || (env.FOLIO_SMTP_PORT === '465' ? 'tls' : 'starttls')
  if (security !== 'tls' && security !== 'starttls' && security !== 'none') {
    throw new Error('FOLIO_SMTP_SECURITY must be tls, starttls or none')
  }
  const port = Number(env.FOLIO_SMTP_PORT || (security === 'tls' ? 465 : security === 'starttls' ? 587 : 25))
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid FOLIO_SMTP_PORT')
  const user = env.FOLIO_SMTP_USERNAME?.trim()
  const pass = env.FOLIO_SMTP_PASSWORD
  if (Boolean(user) !== Boolean(pass)) throw new Error('Set both SMTP credentials or neither')
  if (security === 'none' && (user || env.NODE_ENV === 'production')) throw new Error('SMTP requires TLS in production or with credentials')
  return { provider, from, host, port, security, ...(user && pass && { credentials: { user, pass } }) }
}

function readWebPushEnabled(): boolean {
  const raw = process.env.WEB_PUSH_ENABLED?.trim()
  if (!raw || raw === 'true') return true
  if (raw === 'false') return false
  throw new Error('WEB_PUSH_ENABLED must be true or false')
}

export function readConfig(): Config {
  const port = Number(process.env.PORT ?? 3000)
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error('PORT must be an integer between 0 and 65535')
  }
  const host = process.env.HOST?.trim() || '127.0.0.1'
  const basePath = normalizeBasePath(process.env.BASE_PATH)
  const databaseUrl = process.env.DATABASE_URL?.trim()
  if (!databaseUrl) throw new Error('DATABASE_URL must be set (see .env.example)')

  const meiliUrl = process.env.MEILI_URL?.trim()
  const meiliKey = process.env.MEILI_API_KEY?.trim()
  const meilisearch = meiliUrl
    ? { url: meiliUrl, apiKey: meiliKey ?? '', index: process.env.MEILI_INDEX?.trim() || 'folio' }
    : null

  const auth = readAuthConfig()
  if (auth && auth.redirectUri.pathname !== `${basePath}${CALLBACK_PATH}`) {
    throw new Error(`AUTH_REDIRECT_URI pathname must be ${basePath}${CALLBACK_PATH}`)
  }

  const rawSite = process.env.SITE_URL?.trim()
  const site = auth
    ? `${auth.redirectUri.origin}${basePath}`
    : rawSite
      ? `${parseUrl('SITE_URL', rawSite).origin}${basePath}`
      : `http://127.0.0.1:${port}${basePath}`

  const attachmentsDir = resolve(process.env.ATTACHMENTS_DIR?.trim() || './.data/attachments')

  return {
    port,
    host,
    basePath,
    databaseUrl,
    meilisearch,
    auth,
    site,
    ...readMail(site),
    allowedOrigins: readAllowedOrigins(),
    attachmentsDir,
    attachmentsS3: readAttachmentsS3Config(),
    embeddings: readEmbeddingsConfig(),
    aiGateway: readAiGatewayConfig(),
    trustProxy: readTrustProxy(),
    webPushEnabled: readWebPushEnabled(),
    commit: process.env.APP_COMMIT?.trim() || 'local',
    production: process.env.NODE_ENV === 'production',
  }
}
