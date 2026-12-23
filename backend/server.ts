import './env.ts'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { writeSystemRoles } from './access/roles.ts'
import { createApp } from './app.ts'
import { readConfig } from './config.ts'
import { createDatabase, migrate } from './db.ts'

const config = readConfig()
const db = createDatabase(config.databaseUrl)

await migrate(db)
await writeSystemRoles(db)

const clientDir = fileURLToPath(new URL('../client/', import.meta.url))
const frontendRoot = existsSync(clientDir) ? clientDir : undefined

const { app, collab, accounts, tokens, reindexAll } = await createApp({
  config,
  db,
  frontendRoot,
  logger: process.env.NODE_ENV !== 'test',
  plainHttpOidc: process.env.NODE_ENV !== 'production' && config.auth?.issuer.protocol === 'http:',
})

// Attach Yjs collaborative WebSocket upgrade handler onto Fastify's HTTP server.
collab.attach(app.server)

const address = await app.listen({ port: config.port, host: config.host })
console.log(`Server listening at ${address}`)

// Prune expired sessions & long-expired PATs on boot and once daily.
async function runRetention() {
  try {
    const [prunedSessions, prunedTokens] = await Promise.all([
      accounts.pruneSessions(),
      tokens.pruneExpired(),
    ])
    if (prunedSessions > 0 || prunedTokens > 0) {
      app.log.info({ prunedSessions, prunedTokens }, 'Pruned expired credentials')
    }
  } catch (err) {
    app.log.warn(err, 'Credential retention pruning failed')
  }
}
void runRetention()
const retentionTimer = setInterval(() => void runRetention(), 24 * 60 * 60_000)
retentionTimer.unref()

// Sync Meilisearch index asynchronously at boot so startup stays fast even if Meilisearch warms up.
void reindexAll()
  .then(() => console.log('Search index synchronized'))
  .catch(err => console.warn('Initial search index sync skipped:', err instanceof Error ? err.message : err))

let stopping = false
async function shutdown(signal: string): Promise<void> {
  if (stopping) return
  stopping = true
  console.log(`Received ${signal}, shutting down gracefully...`)
  clearInterval(retentionTimer)
  const hardExit = setTimeout(() => process.exit(1), 10_000)
  hardExit.unref()
  try {
    app.server.closeIdleConnections?.()
    await collab.close()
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
