import { useCallback, useEffect, useState } from 'react'
import { api, errorMessage, isAbortError } from '../api.ts'
import { msg } from '../i18n/messages.ts'
import { useSession } from '../session/SessionProvider.tsx'

interface ResourceOptions {
  /** Waits this many milliseconds after the path changes before asking, as while someone types a search. */
  debounce?: number
  /** Gives up after this many milliseconds and reports the failure. */
  timeout?: number
  shareRef?: string
  /** What a failure says when the error has no message of its own. */
  failure?: string
}

/**
 * Loads one API resource for the signed-in person; `null` loads nothing. Answers belong to the person and the
 * path they were asked for, so a slow earlier request never replaces a later one. A reload keeps the previous
 * data on screen until the new answer arrives. Every failure, a 403 included, is reported as `error`.
 */
export function useResource<T>(path: string | null, { debounce, timeout, shareRef, failure }: ResourceOptions = {}) {
  const { session } = useSession()
  const source = path && `${session?.user?.id ?? ''}:${path}`
  const fallback = failure ?? msg('Could not load this page.')
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<{ source: string; data?: T; error?: string }>()
  useEffect(() => {
    if (!path || !source) return
    const controller = new AbortController()
    const load = () => {
      const timedOut = timeout ? AbortSignal.timeout(timeout) : undefined
      const signal = timedOut ? AbortSignal.any([controller.signal, timedOut]) : controller.signal
      api<T>(path, { signal, shareRef }).then(data => {
        if (!controller.signal.aborted) setState({ source, data })
      }, err => {
        if (controller.signal.aborted || isAbortError(err)) return
        setState({ source, error: timedOut?.aborted ? fallback : errorMessage(err, fallback) })
      })
    }
    const timer = debounce ? setTimeout(load, debounce) : undefined
    if (!debounce) load()
    return () => { clearTimeout(timer); controller.abort() }
  }, [path, source, revision, debounce, timeout, shareRef, fallback])
  const current = state?.source === source ? state : undefined
  const reload = useCallback(() => setRevision(n => n + 1), [])
  return { data: current?.data, error: current?.error, reload }
}
