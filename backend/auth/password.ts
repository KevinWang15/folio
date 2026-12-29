import { randomBytes, scrypt as scryptCallback, timingSafeEqual } from 'node:crypto'
import { PASSWORD_LOGIN_LIMITS } from '#shared/session.ts'
import { ApiProblem } from '../errors.ts'

const { passwordMin, passwordMax } = PASSWORD_LOGIN_LIMITS

const SCRYPT_N = 16_384
const SCRYPT_R = 8
const SCRYPT_P = 1
const KEY_BYTES = 64
const SALT_BYTES = 16
const MAX_MEM = 64 * 1024 * 1024

function deriveScrypt(password: string, salt: Buffer, n: number, r: number, p: number, keyLen: number): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scryptCallback(password.normalize('NFKC'), salt, keyLen, { N: n, r, p, maxmem: MAX_MEM }, (err, derivedKey) => {
      if (err) reject(err)
      else resolve(derivedKey)
    })
  })
}

/** Hashes a password with scrypt in self-describing PHC format: `$scrypt$N=...,r=...,p=...$<salt>$<key>`. */
export async function hashPassword(password: string): Promise<string> {
  if (password.length < passwordMin || password.length > passwordMax) {
    throw new Error(`Password must be between ${passwordMin} and ${passwordMax} characters`)
  }
  const salt = randomBytes(SALT_BYTES)
  const key = await deriveScrypt(password, salt, SCRYPT_N, SCRYPT_R, SCRYPT_P, KEY_BYTES)
  return `$scrypt$N=${SCRYPT_N},r=${SCRYPT_R},p=${SCRYPT_P}$${salt.toString('base64url')}$${key.toString('base64url')}`
}

/** Verifies password against stored scrypt hash in constant time. */
export async function verifyPassword(password: string, storedHash: string): Promise<boolean> {
  if (!password || password.length > passwordMax) return false
  const parts = storedHash.split('$')
  if (parts.length !== 5 || parts[1] !== 'scrypt') return false
  const params = Object.fromEntries(
    parts[2].split(',').map(kv => {
      const [k, v] = kv.split('=')
      return [k, Number(v)]
    }),
  ) as { N?: number; r?: number; p?: number }
  if (!params.N || !params.r || !params.p) return false

  const salt = Buffer.from(parts[3], 'base64url')
  const expected = Buffer.from(parts[4], 'base64url')
  if (salt.byteLength < 8 || expected.byteLength < 32) return false

  try {
    const actual = await deriveScrypt(password, salt, params.N, params.r, params.p, expected.byteLength)
    return actual.byteLength === expected.byteLength && timingSafeEqual(actual, expected)
  } catch {
    return false
  }
}

let dummyHashPromise: Promise<string> | undefined

export async function verifyAgainstDummy(password: string): Promise<false> {
  dummyHashPromise ??= hashPassword('folio-constant-time-dummy-password')
  await verifyPassword(password, await dummyHashPromise)
  return false
}

export interface PasswordRateLimiter {
  check(ip: string, username: string): void
  recordFailure(ip: string, username: string): void
  recordSuccess(username: string): void
}

export function createPasswordRateLimiter(
  {
    maxUserFailures = 6,
    maxIpFailures = 30,
    windowMs = 15 * 60_000,
    maxKeys = 10_000,
  }: { maxUserFailures?: number; maxIpFailures?: number; windowMs?: number; maxKeys?: number } = {},
): PasswordRateLimiter {
  const byIp = new Map<string, number[]>()
  const byUser = new Map<string, number[]>()

  const prune = (bucket: Map<string, number[]>, key: string, now: number): number[] => {
    const existing = bucket.get(key)
    if (!existing) return []
    const fresh = existing.filter(ts => now - ts < windowMs)
    if (fresh.length === 0) bucket.delete(key)
    else bucket.set(key, fresh)
    return fresh
  }

  const record = (bucket: Map<string, number[]>, key: string, now: number) => {
    const next = [...prune(bucket, key, now), now]
    if (!bucket.has(key) && bucket.size >= maxKeys) {
      for (const [k, hits] of bucket) {
        if (hits.every(ts => now - ts >= windowMs)) bucket.delete(k)
      }
      if (bucket.size >= maxKeys) {
        const oldest = bucket.keys().next().value
        if (oldest !== undefined) bucket.delete(oldest)
      }
    }
    bucket.set(key, next)
  }

  const retrySeconds = (timestamps: number[], now: number) =>
    Math.max(1, Math.ceil((timestamps[0] + windowMs - now) / 1000))

  return {
    check(ip, username) {
      const now = Date.now()
      const userKey = username.trim().toLowerCase()
      const ipHits = prune(byIp, ip, now)
      if (ipHits.length >= maxIpFailures) {
        throw new ApiProblem('tooManySignInAttempts', { headers: { 'Retry-After': String(retrySeconds(ipHits, now)) } })
      }
      const userHits = prune(byUser, userKey, now)
      if (userHits.length >= maxUserFailures) {
        throw new ApiProblem('tooManySignInAttempts', { headers: { 'Retry-After': String(retrySeconds(userHits, now)) } })
      }
    },
    recordFailure(ip, username) {
      const now = Date.now()
      record(byIp, ip, now)
      record(byUser, username.trim().toLowerCase(), now)
    },
    recordSuccess(username) {
      byUser.delete(username.trim().toLowerCase())
    },
  }
}
