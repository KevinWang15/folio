import { createHash, randomBytes } from 'node:crypto'
import { crc32 } from 'node:zlib'
import { TOKEN_PREFIX } from '#shared/tokens.ts'

const ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz'
const RANDOM_LENGTH = 40
const CHECKSUM_LENGTH = 6
const SHAPE = new RegExp(`^${TOKEN_PREFIX}[0-9A-Za-z]{${RANDOM_LENGTH + CHECKSUM_LENGTH}}$`)

function randomText(length: number): string {
  let text = ''
  while (text.length < length) {
    for (const byte of randomBytes(length * 2)) {
      if (byte < 248 && text.length < length) text += ALPHABET[byte % ALPHABET.length]
    }
  }
  return text
}

function checksum(random: string): string {
  let value = crc32(random)
  let text = ''
  for (let place = 0; place < CHECKSUM_LENGTH; place++) {
    text = ALPHABET[value % ALPHABET.length] + text
    value = Math.floor(value / ALPHABET.length)
  }
  return text
}

export function newSecret(): string {
  const random = randomText(RANDOM_LENGTH)
  return `${TOKEN_PREFIX}${random}${checksum(random)}`
}

export function isWellFormed(secret: string): boolean {
  if (!SHAPE.test(secret)) return false
  const random = secret.slice(TOKEN_PREFIX.length, TOKEN_PREFIX.length + RANDOM_LENGTH)
  return secret.endsWith(checksum(random))
}

/** The SHA-256 digest Folio stores in place of a secret token: PATs, sessions, share links, invitations, sign-up links. */
export const hashToken = (token: string) => createHash('sha256').update(token).digest()
