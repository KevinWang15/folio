export const TOKEN_PREFIX = 'flpat_'

export const TOKEN_RESOURCES = [
  'docs',
  'spaces',
  'comments',
  'versions',
  'shares',
  'attachments',
  'ai',
  'notifications',
  'favorites',
  'access',
] as const

export type TokenResource = (typeof TOKEN_RESOURCES)[number]
export type TokenAccess = 'read' | 'write'
export type Permission = `${TokenResource}:${TokenAccess}`

export type TokenPermissions = Partial<Record<TokenResource, TokenAccess>>

export function grants(permissions: TokenPermissions, required: Permission): boolean {
  const [resource, action] = required.split(':') as [TokenResource, TokenAccess]
  const held = permissions[resource]
  if (!held) return false
  return action === 'read' ? held === 'read' || held === 'write' : held === 'write'
}

export interface TokenSummary {
  id: string
  name: string
  prefix: string
  permissions: TokenPermissions
  expiresAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

export interface CreateTokenRequest {
  name: string
  permissions: TokenPermissions
  expiresInDays?: number | null
}

export interface CreatedTokenResponse {
  token: TokenSummary
  secret: string
}

export const TOKENS_PATH = '/api/tokens'
export const tokenPath = (id: string) => `${TOKENS_PATH}/${encodeURIComponent(id)}`
