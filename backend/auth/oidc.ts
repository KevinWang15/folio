import { createHash } from 'node:crypto'
import * as oidc from 'openid-client'
import { isUuid } from '#shared/ids.ts'
import type { AuthConfig } from '../config.ts'
import type { Identity } from './accounts.ts'

export interface PendingSignIn {
  state: string
  nonce: string
  codeVerifier: string
}

export interface OidcSignIn {
  start(): Promise<{ url: URL; pending: PendingSignIn }>
  finish(callback: URLSearchParams, pending: PendingSignIn): Promise<Identity>
}

export class SignInCancelled extends Error {
  constructor() {
    super('Sign-in was cancelled at the identity provider')
  }
}

function optionalClaim(claims: oidc.IDToken, name: string): string | null {
  const value = claims[name]
  return typeof value === 'string' && value.trim() !== '' ? value.trim() : null
}

function claim(claims: oidc.IDToken, name: string): string {
  const value = optionalClaim(claims, name)
  if (value === null) throw new Error(`ID token is missing the ${name} claim`)
  return value
}

function deterministicUuid(...parts: string[]): string {
  const bytes = createHash('sha256').update(JSON.stringify(parts)).digest().subarray(0, 16)
  bytes[6] = (bytes[6] & 0x0f) | 0x80
  bytes[8] = (bytes[8] & 0x3f) | 0x80
  const hex = bytes.toString('hex')
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-')
}

const NAME_WORD_RE = /^[\p{L}]+$/u

function titleCaseWord(word: string): string {
  const [first, ...rest] = [...word]
  return first ? first.toLocaleUpperCase('en-US') + rest.join('').toLocaleLowerCase('en-US') : ''
}

function deriveNameFromUsername(username: string): { name: string; givenName: string | null } {
  const trimmed = username.trim()
  const local = (trimmed.split('\\').at(-1) ?? trimmed).split('@', 1)[0]?.trim() ?? ''
  const parts = local.split(/[-._\s]+/).filter(Boolean)
  if (parts.length >= 2 && parts.every(part => NAME_WORD_RE.test(part))) {
    const words = parts.map(titleCaseWord)
    return { name: words.join(' '), givenName: words[0] }
  }
  if (parts.length === 1 && parts[0].length >= 2 && NAME_WORD_RE.test(parts[0])) {
    const word = titleCaseWord(parts[0])
    return { name: word, givenName: word }
  }
  return { name: trimmed, givenName: null }
}

export function createOidcSignIn(config: AuthConfig): OidcSignIn {
  const { issuer, clientId, clientSecret, redirectUri, provider } = config
  const adfs = provider === 'adfs'
  // readAuthConfig accepts an http: issuer only outside production or with ALLOW_INSECURE_OIDC=true.
  const plainHttp = issuer.protocol === 'http:'
  let discovered: Promise<oidc.Configuration> | undefined

  const configuration = () => {
    discovered ??= oidc
      .discovery(issuer, clientId, clientSecret, undefined, {
        execute: [
          ...(plainHttp ? [oidc.allowInsecureRequests] : []),
          ...(adfs ? [oidc.enableNonRepudiationChecks] : []),
        ],
      })
      .catch((error: unknown) => {
        discovered = undefined
        throw error
      })
    return discovered
  }

  return {
    async start() {
      const pending: PendingSignIn = {
        state: oidc.randomState(),
        nonce: oidc.randomNonce(),
        codeVerifier: oidc.randomPKCECodeVerifier(),
      }
      const url = oidc.buildAuthorizationUrl(await configuration(), {
        redirect_uri: redirectUri.href,
        scope: adfs ? 'openid profile email allatclaims' : 'openid profile email',
        state: pending.state,
        nonce: pending.nonce,
        code_challenge: await oidc.calculatePKCECodeChallenge(pending.codeVerifier),
        code_challenge_method: 'S256',
        ...(!adfs && { prompt: 'select_account' }),
      })
      return { url, pending }
    },

    async finish(callback, pending) {
      const current = new URL(redirectUri)
      current.search = callback.toString()
      let tokens: oidc.TokenEndpointResponse & oidc.TokenEndpointResponseHelpers
      try {
        tokens = await oidc.authorizationCodeGrant(await configuration(), current, {
          expectedState: pending.state,
          expectedNonce: pending.nonce,
          pkceCodeVerifier: pending.codeVerifier,
        })
      } catch (error) {
        if (error instanceof oidc.AuthorizationResponseError && error.error === 'access_denied') {
          throw new SignInCancelled()
        }
        throw error
      }
      const claims = tokens.claims()!
      const tid = optionalClaim(claims, 'tid')
      const oid = optionalClaim(claims, 'oid')
      const sub = claim(claims, 'sub')
      const tenantId = tid && isUuid(tid) ? tid : deterministicUuid('folio/oidc/issuer', issuer.href)
      const objectId = oid && isUuid(oid) ? oid : deterministicUuid('folio/oidc/subject', issuer.href, sub)
      const verifiedEmail = claims.email_verified === false ? null : optionalClaim(claims, 'email')
      const username =
        optionalClaim(claims, 'preferred_username')
        ?? optionalClaim(claims, 'upn')
        ?? verifiedEmail
        ?? optionalClaim(claims, 'unique_name')?.split('\\').at(-1)?.trim()
        ?? sub
      const email = verifiedEmail ?? (username.includes('@') ? username : null)
      const givenClaim = optionalClaim(claims, 'given_name')
      const familyClaim = optionalClaim(claims, 'family_name')
      const claimedName =
        optionalClaim(claims, 'name')
        ?? optionalClaim(claims, 'common_name')
        ?? (givenClaim && familyClaim ? `${givenClaim} ${familyClaim}` : null)

      if (claimedName) {
        return { tenantId, objectId, name: claimedName, username, email, givenName: givenClaim }
      }
      const derived = deriveNameFromUsername(username)
      return {
        tenantId,
        objectId,
        name: derived.name,
        username,
        email,
        givenName: givenClaim ?? derived.givenName,
        nameDerived: true,
      }
    },
  }
}
