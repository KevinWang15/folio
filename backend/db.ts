import { existsSync } from 'node:fs'
import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

// Keep DATE columns as YYYY-MM-DD strings.
pg.types.setTypeParser(pg.types.builtins.DATE, value => value)

export type Database = pg.Pool
export type Client = Pick<Database, 'query'>

export function createDatabase(connectionString: string, onError?: (err: Error) => void): Database {
  const pool = new pg.Pool({
    connectionString,
    max: 16,
    connectionTimeoutMillis: 5_000,
    idleTimeoutMillis: 30_000,
  })
  pool.on('error', err => {
    if (onError) onError(err)
    else console.error('PostgreSQL pool idle client error:', err)
  })
  return pool
}

export async function transaction<T>(db: Database, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await db.connect()
  let rollbackFailed = false
  try {
    await client.query('BEGIN')
    const result = await work(client)
    await client.query('COMMIT')
    return result
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {
      rollbackFailed = true
    })
    throw error
  } finally {
    client.release(rollbackFailed ? true : undefined)
  }
}

function migrationsDir(): URL {
  // Works both in dev (`backend/db.ts` -> `backend/migrations/`) and prod (`dist/server/server.js` -> `dist/server/migrations/`).
  const sibling = new URL('./migrations/', import.meta.url)
  if (existsSync(sibling)) return sibling
  return new URL('../backend/migrations/', import.meta.url)
}

const MIGRATION_LOCK = 819_452_001

export async function migrate(db: Database): Promise<string[]> {
  const dir = migrationsDir()
  const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort()
  return transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations')
    const applied = new Set(rows.map(row => row.name))
    const pending = files.filter(file => !applied.has(file))
    for (const file of pending) {
      await client.query(await readFile(new URL(file, dir), 'utf8'))
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
    }
    return pending
  })
}
