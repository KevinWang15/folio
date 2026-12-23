import type { Capability } from '#shared/capabilities.ts'
import { ApiProblem } from '../errors.ts'
import type { Reader } from './load.ts'
import { can, GLOBAL, missingCapability, type ResourceContext, type Target } from './policy.ts'

export function authorize(
  reader: Reader,
  capability: Capability,
  target: Target = GLOBAL,
  resource?: ResourceContext,
): void {
  if (!can(reader.tree, reader.principal, capability, target, resource)) {
    throw new ApiProblem('missingCapability', { detail: missingCapability(capability, target.kind) })
  }
}
