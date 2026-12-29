import './env.ts'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { writeSystemRoles } from './access/roles.ts'
import { createApp } from './app.ts'
import { pruneSignupRequests } from './auth/signup.ts'
import { readConfig } from './config.ts'
import { createDatabase, migrate } from './db.ts'

const config = readConfig()
const db = createDatabase(config.databaseUrl)

await migrate(db)
await writeSystemRoles(db)

const clientDir = fileURLToPath(new URL('../client/', import.meta.url))
const frontendRoot = existsSync(clientDir) ? clientDir : undefined

const { app, collab, search, sync, accounts, tokens } = await createApp({
  config,
  db,
  frontendRoot,
  logger: true,
})

// Attach Yjs collaborative WebSocket upgrade handler onto Fastify's HTTP server.
collab.attach(app.server)

const address = await app.listen({ port: config.port, host: config.host })
console.log(`Server listening at ${address}`)

// Prune expired sessions, long-expired PATs and stale sign-up requests on boot and once daily.
async function runRetention() {
  try {
    const [prunedSessions, prunedTokens, prunedSignupRequests] = await Promise.all([
      accounts.pruneSessions(),
      tokens.pruneExpired(),
      pruneSignupRequests(db),
    ])
    if (prunedSessions > 0 || prunedTokens > 0 || prunedSignupRequests > 0) {
      app.log.info({ prunedSessions, prunedTokens, prunedSignupRequests }, 'Pruned expired sessions, tokens and sign-up requests')
    }
  } catch (err) {
    app.log.warn(err, 'Retention pruning failed')
  }
}
void runRetention()
const retentionTimer = setInterval(() => void runRetention(), 24 * 60 * 60_000)
retentionTimer.unref()

// Sync Meilisearch index asynchronously with bounded boot retry & periodic drift reconciliation.
let stopping = false
let bootSyncTimer: ReturnType<typeof setTimeout> | undefined
async function bootSync(attempt = 1): Promise<void> {
  if (stopping || !search.configured) return
  try {
    await sync.reindexAll()
    console.log(`Search index synchronized${search.semanticEnabled ? ' (semantic enabled)' : ''}`)
    // If embeddings are configured but were still warming up at boot, retry every 15 s, up to three times.
    if (config.embeddings && !search.semanticEnabled && attempt <= 3) {
      bootSyncTimer = setTimeout(() => void bootSync(attempt + 1), 15_000)
      bootSyncTimer.unref()
    }
  } catch (err) {
    console.warn(`Initial search index sync attempt ${attempt} skipped:`, err instanceof Error ? err.message : err)
    if (attempt < 4 && !stopping) {
      const delayMs = Math.min(30_000, attempt * 5_000)
      bootSyncTimer = setTimeout(() => void bootSync(attempt + 1), delayMs)
      bootSyncTimer.unref()
    }
  }
}
void bootSync()

const reconcileTimer = setInterval(() => {
  if (!stopping) void sync.reconcileIfNeeded()
}, 60_000)
reconcileTimer.unref()

async function shutdown(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(`Received ${signal}, shutting down gracefully...`)
  clearInterval(retentionTimer)
  clearInterval(reconcileTimer)
  if (bootSyncTimer) clearTimeout(bootSyncTimer)
  const hardExit = setTimeout(() => process.exit(1), 10_000)
  hardExit.unref()
  try {
    app.server.closeIdleConnections()
    await collab.close()
    await sync.drain()
    await app.close()
    await db.end()
    clearTimeout(hardExit)
  } catch (err) {
    console.error('Shutdown error:', err)
    process.exitCode = 1
  }
}

process.on('SIGINT', () => void shutdown('SIGINT'))
process.on('SIGTERM', () => void shutdown('SIGTERM'))
