import assert from 'node:assert/strict'
import { randomBytes } from 'node:crypto'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { TestContext } from 'node:test'
import type { LightMyRequestResponse } from 'fastify'
import pg from 'pg'
import '../backend/env.ts'
import { BINDINGS_PATH, ORG_PATH, type OrgTreeView } from '#shared/access.ts'
import type { AiGatewayPublicConfig } from '#shared/ai.ts'
import type { BindingScope, DocumentReach, Permission, SystemRole } from '#shared/capabilities.ts'
import {
  DOCS_PATH,
  SHARES_RESOLVE_PATH,
  type DocumentDetail,
  type DocumentSummary,
  type DocumentTreeNode,
  type SharedPage,
} from '#shared/documents.ts'
import { PASSWORD_SESSION_PATH } from '#shared/session.ts'
import { SPACES_PATH, spaceTreePath, type SpaceSummary } from '#shared/spaces.ts'
import { ADMINISTRATOR, bindSystemRole, systemRoleId, writeSystemRoles } from '../backend/access/roles.ts'
import { createApp, type FolioApp } from '../backend/app.ts'
import { hashPassword } from '../backend/auth/password.ts'
import type { Config } from '../backend/config.ts'
import { createDatabase, migrate, transaction, type Database } from '../backend/db.ts'
import type { WebPushService } from '../backend/notifications/push.ts'
import type { FolioSearch } from '../backend/search/index.ts'

type Response = LightMyRequestResponse

const BASE_DB_URL =
  process.env.TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://folio:folio@127.0.0.1:5433/folio'
const MEILI_URL = process.env.MEILI_URL ?? 'http://127.0.0.1:7701'
const MEILI_API_KEY = process.env.MEILI_API_KEY ?? 'folio-development-master-key'

/** The password of every account a test makes with `harness.user`. */
export const TEST_PASSWORD = 'Password123!'

const randomName = () => `folio_test_${randomBytes(6).toString('hex')}`

/** A throwaway database on the test Postgres server. */
export async function createTestDatabase(): Promise<{ url: string; drop(): Promise<void> }> {
  const name = randomName()
  const admin = async (sql: string) => {
    const pool = new pg.Pool({ connectionString: BASE_DB_URL })
    try {
      await pool.query(sql)
    } finally {
      await pool.end()
    }
  }
  await admin(`CREATE DATABASE "${name}"`)
  const url = new URL(BASE_DB_URL)
  url.pathname = `/${name}`
  return { url: url.toString(), drop: () => admin(`DROP DATABASE IF EXISTS "${name}" WITH (FORCE)`) }
}

/** The response's JSON body, after checking its status so a failure shows at the request that failed. */
export function json<T>(response: Response, status = 200): T {
  assert.equal(response.statusCode, status, response.body)
  return response.json<T>()
}

/** Polls until `check` passes, for work Folio finishes after it responds, such as sending mail. */
export async function eventually(check: () => boolean | Promise<boolean>, what: string, timeoutMs = 5_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!await check()) {
    if (Date.now() > deadline) assert.fail(`Timed out waiting for ${what}`)
    await new Promise(resolve => setTimeout(resolve, 20))
  }
}

interface TestUser {
  id: string
  cookie: string
}

export interface TestHarness {
  db: Database
  folio: FolioApp
  /**
   * Makes a staff account with `TEST_PASSWORD` and signs it in. `admin` binds the Administrator roles.
   * `personal` makes a self-registered account instead, which has only its personal space.
   */
  user(username: string, options?: { name?: string; email?: string; admin?: boolean; personal?: boolean }): Promise<TestUser>
  /** Signs in with a password and returns the session cookie. */
  signIn(username: string, password?: string): Promise<string>
  close(): Promise<void>
}

let personalPasswordHash: Promise<string> | undefined

export async function createTestHarness(options: {
  /** Index into a throwaway Meilisearch index instead of searching Postgres. */
  meilisearch?: boolean
  embeddings?: Config['embeddings']
  searchOverride?: FolioSearch
  webPush?: (db: Database) => Promise<WebPushService>
  aiGateway?: AiGatewayPublicConfig
  mailer?: Config['mailer']
  signupEnabled?: boolean
  basePath?: string
  site?: string
  /** Serve the web app from this folder, as a production server does. */
  frontendRoot?: string
  webPushEnabled?: boolean
} = {}): Promise<TestHarness> {
  const database = await createTestDatabase()
  const db = createDatabase(database.url)
  await migrate(db)
  await writeSystemRoles(db)

  const attachmentsDir = await mkdtemp(join(tmpdir(), 'folio-test-att-'))
  const meilisearch = options.meilisearch ? { url: MEILI_URL, apiKey: MEILI_API_KEY, index: randomName() } : null
  const basePath = options.basePath ?? ''
  const config: Config = {
    port: 0,
    host: '127.0.0.1',
    basePath,
    databaseUrl: database.url,
    meilisearch,
    ...(options.embeddings && { embeddings: options.embeddings }),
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
    searchOverride: options.searchOverride,
    frontendRoot: options.frontendRoot,
    ...(options.webPush && { webPushOverride: await options.webPush(db) }),
    collabSaveRetryMs: 50,
  })

  async function signIn(username: string, password = TEST_PASSWORD) {
    const response = await folio.app.inject({ method: 'POST', url: basePath + PASSWORD_SESSION_PATH, payload: { username, password } })
    assert.equal(response.statusCode, 200, response.body)
    return extractSessionCookie(response.headers)
  }

  return {
    db,
    folio,
    signIn,
    async user(username, { name = username, email, admin = false, personal = false } = {}) {
      const { id } = personal
        ? await folio.accounts.createAccount(db, {
            username, name, email, signup: { passwordHash: await (personalPasswordHash ??= hashPassword(TEST_PASSWORD)) },
          })
        : await folio.accounts.setPassword({ username, password: TEST_PASSWORD, name, email })
      if (admin) {
        await transaction(db, async client => {
          for (const grant of ADMINISTRATOR) await bindSystemRole(client, { type: 'user', id }, grant.role, grant.place)
        })
      }
      return { id, cookie: await signIn(username) }
    },
    async close() {
      await folio.collab.close()
      await folio.app.close()
      await db.end()
      await rm(attachmentsDir, { recursive: true, force: true })
      await database.drop()
      if (meilisearch) {
        await fetch(`${MEILI_URL}/indexes/${meilisearch.index}`, {
          method: 'DELETE', headers: { Authorization: `Bearer ${MEILI_API_KEY}` },
        })
      }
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

/** Adds an organization node under the root and returns its id. */
export async function orgNode(app: FolioApp['app'], cookie: string, name: string): Promise<string> {
  const parentId = json<OrgTreeView>(await app.inject({ url: ORG_PATH, headers: { cookie } })).rootId
  const tree = json<OrgTreeView>(await app.inject({ method: 'POST', url: `${ORG_PATH}/nodes`, headers: { cookie }, payload: { parentId, name } }), 201)
  return tree.nodes.find(node => node.name === name)!.id
}

/** A space in a new organization node, which staff elsewhere in the organization can't see. */
export async function privateSpace(app: FolioApp['app'], cookie: string, name: string): Promise<SpaceSummary> {
  const orgNodeId = await orgNode(app, cookie, name)
  return json<SpaceSummary>(await app.inject({ method: 'POST', url: SPACES_PATH, headers: { cookie }, payload: { name, orgNodeId } }), 201)
}

/** Opens a share link the way its recipient does and returns the link's HttpOnly session cookie. */
export async function openShare(app: FolioApp['app'], token: string, options: { password?: string; pageId?: string } = {}) {
  const response = await app.inject({ method: 'POST', url: SHARES_RESOLVE_PATH, payload: { token, ...options } })
  const body = json<{ grant: { id: string }; pages: SharedPage[]; document: DocumentDetail }>(response)
  const [cookie, ...attributes] = String(response.headers['set-cookie']).split(';').map(part => part.trim())
  assert.match(cookie!, new RegExp(`^folio_share_${body.grant.id}=`))
  assert.ok(attributes.includes('HttpOnly'))
  return { cookie: cookie!, ref: body.grant.id, pages: body.pages, document: body.document }
}

/** A search backend that finds what `search` returns and ignores every index update. */
export function searchStub(search: FolioSearch['search']): FolioSearch {
  const ignore = async () => undefined
  return {
    configured: true,
    semanticEnabled: false,
    vectorsIncomplete: false,
    embeddingsAvailable: async () => false,
    search,
    reindexAll: ignore,
    putDocuments: ignore,
    removeDocuments: ignore,
    removeDocumentsForSpace: ignore,
    putSpaces: ignore,
    removeSpaces: ignore,
    putComments: ignore,
    removeCommentsForDocument: ignore,
    removeCommentsForSpace: ignore,
    putOrgs: ignore,
    removeOrgs: ignore,
  }
}

/**
 * Two self-registered people, olive and robin, and olive's pages Fieldwork > Hedgerow > Mistletoe
 * and Spare in her personal space. Robin can read nothing until a test grants it.
 */
export async function documentFixture(t: TestContext) {
  const inbox: string[] = []
  const harness = await createTestHarness({ mailer: async mail => { inbox.push(mail.text) } })
  t.after(() => harness.close())
  const { db, folio: { app } } = harness
  const person = async (username: string) => {
    const email = username + '@example.org'
    return { ...await harness.user(username, { email, personal: true }), email }
  }
  const owner = await person('olive')
  const reader = await person('robin')
  const read = (url: string, cookie = '') => app.inject({ url, headers: { cookie } })
  const send = (url: string, payload: object, cookie = owner.cookie) =>
    app.inject({ method: 'POST', url, payload, headers: { cookie } })
  const patch = (url: string, payload: object, cookie = owner.cookie) =>
    app.inject({ method: 'PATCH', url, payload, headers: { cookie } })
  const put = (url: string, cookie = owner.cookie) => app.inject({ method: 'PUT', url, headers: { cookie } })
  const remove = (url: string, cookie = owner.cookie) => app.inject({ method: 'DELETE', url, headers: { cookie } })
  const spaceId = json<{ spaces: SpaceSummary[] }>(await read(SPACES_PATH, owner.cookie)).spaces[0]!.id
  const page = async (title: string, parentId?: string) =>
    json<DocumentDetail>(await send(DOCS_PATH, { title, parentId, spaceId, markdown: title }), 201).id
  const root = await page('Fieldwork')
  const child = await page('Hedgerow', root)
  const leaf = await page('Mistletoe', child)
  const other = await page('Spare')
  /** Binds a role to robin and returns the binding's id. */
  const grant = async (roleId: string, scope: BindingScope) => json<{ id: string }>(await send(BINDINGS_PATH, {
    subject: { type: 'user', id: reader.id }, roleId, scope,
  }), 201).id
  /** Grants robin a system role on Fieldwork. */
  const bind = async (reach: DocumentReach, excludedIds: string[] = [], role: SystemRole = 'DocReviewer') =>
    grant(await systemRoleId(db, role), { kind: 'document', documentId: root, reach, excludedIds })
  /** Grants robin a system role on olive's space. */
  const bindSpace = async (role: SystemRole) => grant(await systemRoleId(db, role), { kind: 'space', spaceId })
  /** A custom role. Neither person may create one through the API. */
  const role = async (name: string, permissions: Permission[]) => (await db.query<{ id: string }>(
    'INSERT INTO roles (name, permissions) VALUES ($1, $2) RETURNING id', [name, JSON.stringify(permissions)],
  )).rows[0]!.id
  const unbind = async (id: string) => assert.equal((await remove(BINDINGS_PATH + '/' + id)).statusCode, 204)
  const home = async (view: string) =>
    json<{ documents: DocumentSummary[] }>(await read(DOCS_PATH + '?view=' + view, reader.cookie)).documents
  const tree = async (cookie = reader.cookie) => json<{ tree: DocumentTreeNode[] }>(await read(spaceTreePath(spaceId), cookie)).tree
  return {
    harness, db, app, inbox, owner, reader, spaceId, root, child, leaf, other,
    read, send, patch, put, remove, page, grant, bind, bindSpace, unbind, role, home, tree,
  }
}
