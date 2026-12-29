import assert from 'node:assert/strict'
import { SHARES_RESOLVE_PATH } from '#shared/documents.ts'
import '../backend/env.ts'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import pg from 'pg'
import { createApp, type FolioApp } from '../backend/app.ts'
import { writeSystemRoles } from '../backend/access/roles.ts'
import type { AiGatewayPublicConfig } from '#shared/ai.ts'
import type { Config } from '../backend/config.ts'
import { createDatabase, migrate, type Database } from '../backend/db.ts'
import type { WebPushService } from '../backend/notifications/push.ts'
import { createFallbackSearch, type FolioSearch } from '../backend/search/index.ts'

const BASE_DB_URL =
  process.env.TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://folio:folio@127.0.0.1:5433/folio'

export interface TestHarness {
  db: Database
  folio: FolioApp
  attachmentsDir: string
  close(): Promise<void>
}

export async function createTestHarness(options: {
  meilisearch?: { url: string; apiKey: string; index: string } | null
  searchOverride?: FolioSearch
  aiGateway?: AiGatewayPublicConfig
  mailer?: Config['mailer']
  signupEnabled?: boolean
  basePath?: string
  site?: string
  webPushEnabled?: boolean
  webPushOverride?: WebPushService | null
} = {}): Promise<TestHarness> {
  const suffix = randomBytes(6).toString('hex')
  const dbName = `folio_test_${suffix}`
  const adminUrl = new URL(BASE_DB_URL)
  const adminPool = new pg.Pool({ connectionString: adminUrl.toString() })
  await adminPool.query(`CREATE DATABASE "${dbName}"`)
  await adminPool.end()

  const testUrl = new URL(BASE_DB_URL)
  testUrl.pathname = `/${dbName}`
  const db = createDatabase(testUrl.toString())
  await migrate(db)
  await writeSystemRoles(db)

  const attachmentsDir = await mkdtemp(join(tmpdir(), 'folio-test-att-'))
  const config: Config = {
    port: 0,
    host: '127.0.0.1',
    basePath: options.basePath ?? '',
    databaseUrl: testUrl.toString(),
    meilisearch: options.meilisearch ?? null,
    auth: null,
    ...(options.mailer && { mailer: options.mailer }),
    signupEnabled: options.signupEnabled ?? false,
    site: options.site ?? 'http://127.0.0.1:3000',
    allowedOrigins: [],
    attachmentsDir,
    ...(options.aiGateway && { aiGateway: options.aiGateway }),
    trustProxy: false,
    webPushEnabled: options.webPushEnabled ?? true,
    commit: 'local',
    production: false,
  }

  const folio = await createApp({
    config,
    db,
    logger: false,
    searchOverride: options.searchOverride ?? (options.meilisearch ? undefined : createFallbackSearch(db)),
    ...(options.webPushOverride !== undefined && { webPushOverride: options.webPushOverride }),
  })

  return {
    db,
    folio,
    attachmentsDir,
    async close() {
      await folio.collab.close()
      await folio.app.close()
      await db.end()
      await rm(attachmentsDir, { recursive: true, force: true })
      const dropPool = new pg.Pool({ connectionString: adminUrl.toString() })
      await dropPool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
      await dropPool.end()
    },
  }
}

export function extractSessionCookie(headers: Record<string, unknown>): string {
  const raw = headers['set-cookie']
  const list = Array.isArray(raw) ? raw.map(String) : typeof raw === 'string' ? [raw] : []
  const match = list.find(c => /^(?:__Host-)?folio_session=/.test(c))
  if (!match) throw new Error('Expected folio_session Set-Cookie header')
  return match.split(';')[0]!
}

export async function openShare(app: FolioApp['app'], token: string, password?: string) {
  const response = await app.inject({ method: 'POST', url: SHARES_RESOLVE_PATH, payload: { token, password } })
  assert.equal(response.statusCode, 200, response.body)
  const cookie = String(response.headers['set-cookie'])
  assert.match(cookie, /HttpOnly/)
  return { cookie: cookie.split(';')[0]!, ref: response.json<{ grant: { id: string } }>().grant.id }
}
