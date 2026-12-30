import { UUID_PATTERN } from '#shared/ids.ts'
import { ApiProblem } from './errors.ts'

export const uuid = { type: 'string', pattern: UUID_PATTERN } as const

/** A single-use link secret: 32 random bytes in base64url (sign-up links, invitation proofs). */
export const linkToken = { type: 'string', pattern: '^[A-Za-z0-9_-]{43}$' } as const

/** Route params of a `/:id` route. */
export const idParams = { type: 'object', required: ['id'], properties: { id: uuid } } as const

/**
 * The query of a route a share-link visitor may call: only `shareRef`, the share-link session the
 * visitor reads and writes through (read by `shares.forRequest`).
 */
export const shareQuery = { type: 'object', additionalProperties: false, properties: { shareRef: uuid } } as const

/** A `limit` query parameter. Read it with `parseLimit`, which checks its range. */
export const limitQuery = { type: 'string', maxLength: 10 } as const

/**
 * Reads a `limit` query parameter declared with `limitQuery`: a whole number from 1 to `max`, or `fallback`
 * when there is none. Any other value is refused with an error that gives the range, never clamped.
 */
export function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined) return fallback
  const limit = Number(raw)
  if (!/^[0-9]+$/.test(raw) || limit < 1 || limit > max) {
    throw new ApiProblem('invalidInput', { detail: `limit must be a whole number from 1 to ${max}.` })
  }
  return limit
}

/** A boolean query flag. It is set by `?name=1` and unset by leaving it out. */
export const flagQuery = { type: 'string', enum: ['1'] } as const

export const sharingFields = {
  reach: { type: 'string', enum: ['self', 'subtree'] },
  excludedIds: { type: 'array', maxItems: 100, uniqueItems: true, items: uuid },
} as const

export function filled(maxLength: number) {
  return { type: 'string', minLength: 1, maxLength, pattern: '\\S' } as const
}

export function optionalText(maxLength: number) {
  return { type: 'string', maxLength } as const
}

export function nullableText(maxLength: number) {
  return { anyOf: [{ type: 'null' }, { type: 'string', maxLength }] } as const
}

export function nullableUuid() {
  return { anyOf: [{ type: 'null' }, uuid] } as const
}
