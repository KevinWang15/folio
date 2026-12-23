import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { CALLBACK_PATH } from '#shared/session.ts'

export interface AuthConfig {
  provider: 'oidc' | 'entra' | 'adfs'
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
  distribution: { mean: number; sigma: number }
  queryTimeoutMs: number
}

export interface AiConfig {
  apiUrl: string
  apiKey: string
  model: string
}

export interface Config {
  port: number
  host: string
  basePath: string
  databaseUrl: string
  meilisearch: { url: string; apiKey: string; index: string } | null
  auth: AuthConfig | null
  site: string
  attachmentsDir: string
  embeddings?: EmbeddingsConfig
  ai?: AiConfig
  trustProxy?: boolean | string | string[]
}

function normalizeBasePath(raw: string | undefined): string {
  const trimmed = (raw ?? '/').trim()
  if (!trimmed || trimmed === '/') return ''
  return `/${trimmed.replace(/^\/+|\/+$/g, '')}`
}

function parseUrl(name: string, raw: string): URL {
  if (!URL.canParse(raw)) throw new Error(`${name} must be a valid URL`)
  return new URL(raw)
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
  const secretFile = process.env.AUTH_CLIENT_SECRET_FILE?.trim()
  const secretInline = process.env.AUTH_CLIENT_SECRET?.trim()
  const redirectRaw = process.env.AUTH_REDIRECT_URI?.trim()

  if (!issuerRaw && !clientId && !secretFile && !secretInline && !redirectRaw) {
    return null
  }
  if (!issuerRaw || !clientId || (!secretFile && !secretInline) || !redirectRaw) {
    throw new Error('AUTH_ISSUER, AUTH_CLIENT_ID, AUTH_CLIENT_SECRET (or AUTH_CLIENT_SECRET_FILE), and AUTH_REDIRECT_URI must all be set together')
  }
  const providerRaw = (process.env.AUTH_PROVIDER ?? 'oidc').trim()
  if (providerRaw !== 'oidc' && providerRaw !== 'entra' && providerRaw !== 'adfs') {
    throw new Error('AUTH_PROVIDER must be oidc, entra, or adfs')
  }
  const clientSecret = secretFile ? readFileSync(secretFile, 'utf8').trim() : secretInline!
  return {
    provider: providerRaw,
    issuer: parseUrl('AUTH_ISSUER', issuerRaw),
    clientId,
    clientSecret,
    redirectUri: parseUrl('AUTH_REDIRECT_URI', redirectRaw),
  }
}

function readEmbeddingsConfig(): EmbeddingsConfig | undefined {
  const rawUrl = process.env.EMBEDDINGS_URL?.trim()
  const model = process.env.EMBEDDINGS_MODEL?.trim()
  const secretFile = process.env.EMBEDDINGS_API_KEY_FILE?.trim()
  const inlineKey = process.env.EMBEDDINGS_API_KEY?.trim()
  if (!rawUrl && !model) return undefined
  if (!rawUrl || !model) throw new Error('EMBEDDINGS_URL and EMBEDDINGS_MODEL must be set together')
  const apiKey = secretFile ? readFileSync(secretFile, 'utf8').trim() : inlineKey
  const dimRaw = process.env.EMBEDDINGS_DIMENSIONS?.trim()
  const dimensions = dimRaw ? Number(dimRaw) : undefined
  if (dimensions !== undefined && (!Number.isInteger(dimensions) || dimensions < 1)) {
    throw new Error('EMBEDDINGS_DIMENSIONS must be a positive integer')
  }
  const queryTimeoutMs = Number(process.env.EMBEDDINGS_QUERY_TIMEOUT_MS ?? 4000)
  const mean = unitFloat('EMBEDDINGS_DIST_MEAN', 0.74)
  const sigma = unitFloat('EMBEDDINGS_DIST_SIGMA', 0.06)
  return {
    url: parseUrl('EMBEDDINGS_URL', rawUrl),
    model,
    ...(apiKey && { apiKey }),
    queryPrefix: process.env.EMBEDDINGS_QUERY_PREFIX ?? '',
    ...(dimensions !== undefined && { dimensions }),
    semanticRatio: unitFloat('EMBEDDINGS_SEMANTIC_RATIO', 0.5),
    minSimilarity: unitFloat('EMBEDDINGS_MIN_SIMILARITY', 0.58),
    distribution: { mean, sigma: sigma > 0 ? sigma : 0.06 },
    queryTimeoutMs: Number.isInteger(queryTimeoutMs) && queryTimeoutMs >= 500 ? queryTimeoutMs : 4000,
  }
}

function readAiConfig(): AiConfig | undefined {
  const apiUrl = process.env.AI_API_URL?.trim()
  const apiKey = process.env.AI_API_KEY?.trim()
  const model = process.env.AI_MODEL?.trim()
  if (!apiUrl || !apiKey || !model) return undefined
  parseUrl('AI_API_URL', apiUrl)
  return { apiUrl: apiUrl.replace(/\/+$/, ''), apiKey, model }
}

function readTrustProxy(): boolean | string | string[] | undefined {
  const raw = process.env.TRUST_PROXY?.trim()
  if (!raw) return undefined
  if (raw === 'true') return true
  if (raw === 'false') return false
  const parts = raw.split(',').map(p => p.trim()).filter(Boolean)
  return parts.length > 1 ? parts : parts[0]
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

  const site = auth
    ? `${auth.redirectUri.origin}${basePath}`
    : (process.env.SITE_URL?.trim().replace(/\/+$/, '') || `http://127.0.0.1:${port}${basePath}`)

  const attachmentsDir = resolve(process.env.ATTACHMENTS_DIR?.trim() || './.data/attachments')

  return {
    port,
    host,
    basePath,
    databaseUrl,
    meilisearch,
    auth,
    site,
    attachmentsDir,
    embeddings: readEmbeddingsConfig(),
    ai: readAiConfig(),
    trustProxy: readTrustProxy(),
  }
}
