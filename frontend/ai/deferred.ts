import type { AiRun } from './run.ts'

// Kept apart from run.ts, so the plugin runtime can return runs without loading the AI libraries up front.

/** A run that starts once `start` resolves, returned at once: events wait for it, cancel reaches it. */
export function deferredRun(start: Promise<AiRun>): AiRun {
  let started: AiRun | undefined
  let cancelled = false
  const ready = start.then(run => {
    started = run
    if (cancelled) run.cancel()
    return run
  })
  return {
    events: { async *[Symbol.asyncIterator]() { yield* (await ready).events } },
    result: ready.then(run => run.result),
    cancel: () => {
      cancelled = true
      started?.cancel()
    },
  }
}
