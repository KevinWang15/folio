export const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
export const UUID_PATTERN = '^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$'
export const SLUG_RE = /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$/
export const SLUG_PATTERN = '^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]?$'

export function isUuid(value: string): boolean {
  return UUID_RE.test(value)
}

export function slugify(input: string): string {
  const base = input
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
  return base || 'space'
}
