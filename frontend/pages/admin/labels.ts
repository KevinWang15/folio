import { msg } from '../../i18n/messages.ts'
import type { CapabilityScope, OrgReach } from '#shared/capabilities.ts'

export const SCOPE_LABELS: Record<CapabilityScope, string> = {
  get global() { return msg('Global') },
  get organization() { return msg('Organization') },
  get space() { return msg('Space') },
  get document() { return msg('Document') },
}

/** Every capability scope, widest first. */
export const SCOPES = Object.keys(SCOPE_LABELS) as CapabilityScope[]

export const ORG_REACH_LABELS: Record<OrgReach, string> = {
  get self() { return msg('This organization only') },
  get descendants() { return msg('This organization and everything below it') },
  get ancestors() { return msg('This organization and everything above it') },
}
