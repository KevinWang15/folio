import { UUID_PATTERN } from '#shared/ids.ts'

export const uuid = { type: 'string', pattern: UUID_PATTERN } as const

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
