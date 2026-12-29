import type { GlobalCapability, OrganizationCapability } from './capabilities.ts'
import type { SearchType } from './search.ts'
import type { TokenPermissions } from './tokens.ts'

export const SIGN_IN_PATH = '/oauth/login'
export const CALLBACK_PATH = '/oauth/callback'
export const SESSION_PATH = '/api/session'
export const PASSWORD_SESSION_PATH = '/api/session/password'
/** POST with `Authorization: Bearer flpat_…`: signs this browser in with the token's permissions. */
export const TOKEN_SESSION_PATH = '/api/session/token'
export const SIGNUP_REQUEST_PATH = '/api/signup/request'
export const SIGNUP_VERIFY_PATH = '/api/signup/verify'
export const SIGNUP_COMPLETE_PATH = '/api/signup/complete'
export const SIGNUP_USERNAME_PATTERN = '^[a-zA-Z0-9][a-zA-Z0-9_.\\x2d]{2,39}$'
export const SIGNUP_RESEND_SECONDS = 60

export interface CompleteSignupRequest {
  token: string
  username: string
  name: string
  password: string
}

export const CHANGE_PASSWORD_PATH = '/api/session/password/change'
export const IMPERSONATION_PATH = '/api/session/impersonation'
export const SIGN_IN_PROBLEM_PARAM = 'signInProblem'

export type SignInProblem = 'cancelled' | 'failed'

export const PASSWORD_LOGIN_LIMITS = {
  username: 200,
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
  organization: OrganizationCapability[]
}

export interface Session {
  user: (User & { id: string }) | null
  abilities: Abilities
  oidcEnabled: boolean
  signupEnabled: boolean
  canReadManagedGroups?: boolean
  /** The result types this caller can search, so search shows only filters that can find something. */
  searchTypes: SearchType[]
  permissions?: TokenPermissions
  impersonator?: { id: string; name: string; username: string }
}

/** Whether someone is signed in and may use AI: Ask AI, the inline copilot and plugins' `ctx.ai`. */
export function mayUseAi(session: Session | null): boolean {
  return Boolean(session?.user && session.abilities.global.includes('ai.use'))
}

export interface PasswordSignInRequest {
  username: string
  password: string
}

export interface ImpersonationRequest {
  userId: string
}
