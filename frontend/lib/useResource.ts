import { useCallback, useEffect, useState } from 'react'
import { api, ApiError } from '../api.ts'
import { msg } from '../i18n/messages.ts'

interface ResourceState<T> {
  path: string
  revision: number
  data?: T
  error?: string
  forbidden?: boolean
}

// Loads one API resource. A reload keeps the previous data on screen until
// the new response arrives. A 403 is reported as `forbidden`, not an error,
// so a screen can leave out data the caller may not read.
export function useResource<T>(path: string | null) {
  const [revision, setRevision] = useState(0)
  const [state, setState] = useState<ResourceState<T>>()
  useEffect(() => {
    if (!path) return
    const controller = new AbortController()
    api<T>(path, { signal: controller.signal }).then(data => {
      if (!controller.signal.aborted) setState({ path, revision, data })
    }).catch(err => {
      if (controller.signal.aborted) return
      if (err instanceof ApiError && err.status === 403) setState({ path, revision, forbidden: true })
      else setState({ path, revision, error: err instanceof Error ? err.message : msg('Could not load this page.') })
    })
    return () => controller.abort()
  }, [path, revision])
  const current = path && state?.path === path ? state : undefined
  const reload = useCallback(() => setRevision(n => n + 1), [])
  return {
    data: current?.data,
    error: current?.error,
    forbidden: !!current?.forbidden,
    loading: !!path && current?.revision !== revision,
    reload,
  }
}
