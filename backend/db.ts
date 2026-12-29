import { readdir, readFile } from 'node:fs/promises'
import pg from 'pg'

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

/** Runs `work` in a read-only transaction that sees one committed snapshot for every query. */
export function readSnapshot<T>(db: Database, work: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  return transaction(db, async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY')
    return work(client)
  })
}

const PG_ERROR_CODES = {
  uniqueViolation: '23505',
  foreignKeyViolation: '23503',
  restrictViolation: '23001',
} as const

/** Whether `err` is a PostgreSQL error with the given SQLSTATE. */
export function isPgError(err: unknown, code: keyof typeof PG_ERROR_CODES): boolean {
  return (err as { code?: unknown } | null)?.code === PG_ERROR_CODES[code]
}

/** Escapes `%`, `_` and `\` for a LIKE pattern that uses `ESCAPE '\'`. */
export function escapeLike(text: string): string {
  return text.replace(/[%_\\]/g, '\\$&')
}

const MIGRATION_LOCK = 819_452_001

export async function migrate(db: Database): Promise<string[]> {
  const dir = new URL('./migrations/', import.meta.url)
  const files = (await readdir(dir)).filter(file => file.endsWith('.sql')).sort()
  return transaction(db, async client => {
    await client.query('SELECT pg_advisory_xact_lock($1)', [MIGRATION_LOCK])
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())')
    const { rows } = await client.query<{ name: string }>('SELECT name FROM schema_migrations')
    const applied = new Set(rows.map(row => row.name))
    if (rows.some(row => !files.includes(row.name))) {
      throw new Error('Database schema does not match this release. Refusing to apply migrations.')
    }
    const pending = files.filter(file => !applied.has(file))
    for (const file of pending) {
      await client.query(await readFile(new URL(file, dir), 'utf8'))
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [file])
    }
    return pending
  })
}
