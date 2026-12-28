import { msg } from '../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { api, ApiError } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { useDocumentChange } from '../workspace/documentActions.ts'

// Key responses by user and request. A slow previous search must never
// replace the current one or briefly look like a list with no results.
export function useDriveData<T>(url: string, debounce = false) {
  const { session } = useSession()
  const [revision, setRevision] = useState(0)
  const key = [session?.user?.id, url, revision].join(':')
  const [result, setResult] = useState<{ key: string; data?: T; error?: string }>()
  useDocumentChange(() => setRevision(n => n + 1))
  useEffect(() => {
    const controller = new AbortController()
    const timer = setTimeout(() => {
      const timeout = AbortSignal.timeout(15_000)
      api<T>(url, { signal: AbortSignal.any([controller.signal, timeout]) }).then(data => {
        if (!controller.signal.aborted) setResult({ key, data })
      }).catch(err => {
        if (controller.signal.aborted) return
        setResult({ key, error: timeout.aborted ? msg('Loading documents timed out.')
          : err instanceof ApiError ? err.message : msg('Could not load documents. Check your connection.') })
      })
    }, debounce ? 200 : 0)
    return () => { clearTimeout(timer); controller.abort() }
  }, [url, key, debounce])
  const current = result?.key === key ? result : undefined
  return {
    data: current?.data,
    error: current?.error,
    retry: () => setRevision(n => n + 1),
  }
}
