import type { SpaceSummary } from '#shared/spaces.ts'

/** The sidebar loads the trees of the first spaces up front, so they open without waiting. */
export const PRELOADED_TREES = 6

/**
 * Whether a space starts open in the sidebar: wiki spaces with pages, among those preloaded. It is decided
 * from the space list alone, so a space never opens by itself once its tree arrives.
 */
export const opensByDefault = (space: SpaceSummary, index: number) =>
  space.kind === 'wiki' && space.docCount > 0 && index < PRELOADED_TREES
