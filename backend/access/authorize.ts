import type { Capability } from '#shared/capabilities.ts'
import { ApiProblem } from '../errors.ts'
import type { Reader } from './load.ts'
import { can, GLOBAL, missingCapability, onDocument, type ResourceContext, type Target } from './policy.ts'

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

/** All history and discussion operations require a readable document with review access. */
export function authorizeReview(
  reader: Reader,
  doc: { id: string; spaceId: string; orgNodeId: string | null; ownerId: string },
) {
  const target = onDocument(doc)
  const context = { ownerId: doc.ownerId }
  authorize(reader, 'doc.read', target, context)
  authorize(reader, 'doc.review', target, context)
}
