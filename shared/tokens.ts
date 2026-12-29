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
  'settings',
  'access',
] as const

type TokenResource = (typeof TOKEN_RESOURCES)[number]
type TokenAccess = 'read' | 'write'
export type TokenScope = `${TokenResource}:${TokenAccess}`

export type TokenPermissions = Partial<Record<TokenResource, TokenAccess>>

export function grants(permissions: TokenPermissions, required: TokenScope): boolean {
  const [resource, action] = required.split(':') as [TokenResource, TokenAccess]
  const held = permissions[resource]
  if (!held) return false
  return action === 'read' ? held === 'read' || held === 'write' : held === 'write'
}

export interface TokenSummary {
  id: string
  name: string
  description: string
  prefix: string
  permissions: TokenPermissions
  expiresAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

export interface CreateTokenRequest {
  name: string
  description?: string
  permissions: TokenPermissions
  expiresInDays?: number | null
}

export interface UpdateTokenRequest {
  name?: string
  description?: string
  permissions?: TokenPermissions
}

export interface CreatedTokenResponse {
  token: TokenSummary
  secret: string
}

export const TOKENS_PATH = '/api/tokens'
export const tokenPath = (id: string) => `${TOKENS_PATH}/${encodeURIComponent(id)}`

/** Folio's MCP server (Streamable HTTP), authenticated with a personal access token. */
export const MCP_PATH = '/mcp'
export const tokenRegeneratePath = (id: string) => `${tokenPath(id)}/regenerate`
