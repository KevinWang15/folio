import type { GlobalCapability, OrganizationCapability } from './capabilities.ts'
import type { TokenPermissions } from './tokens.ts'

export const SIGN_IN_PATH = '/oauth/login'
export const CALLBACK_PATH = '/oauth/callback'
export const SESSION_PATH = '/api/session'
export const PASSWORD_SESSION_PATH = '/api/session/password'
export const CHANGE_PASSWORD_PATH = '/api/session/password/change'
export const IMPERSONATION_PATH = '/api/session/impersonation'
export const SIGN_IN_PROBLEM_PARAM = 'signInProblem'

export type SignInProblem = 'cancelled' | 'failed'

export const PASSWORD_LOGIN_LIMITS = {
  username: 120,
  passwordMin: 8,
  passwordMax: 256,
} as const

export interface User {
  id?: string
  name: string
  username: string
  email?: string | null
  givenName: string | null
  avatar?: string
}

export interface Abilities {
  global: GlobalCapability[]
  ownGlobal: GlobalCapability[]
  organization: OrganizationCapability[]
}

export interface Session {
  user: (User & { id: string }) | null
  abilities: Abilities
  oidcEnabled: boolean
  aiConfigured: boolean
  managesGroups?: boolean
  permissions?: TokenPermissions
  impersonator?: { id: string; name: string; username: string }
}

export interface PasswordSignInRequest {
  username: string
  password: string
}

export interface ImpersonationRequest {
  userId: string
}
