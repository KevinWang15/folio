import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useRef, useState } from 'react'
import { SIDEBAR_PINS_PATH, type SidebarPin } from '#shared/documents.ts'
import { api } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { useDocumentChange } from './documentActions.ts'

export const sidebarPinKey = (id: string) => 'sidebar-pin:' + id

// Titles are always supplied by the caller's current authorized view.
export function useSidebarPins(userId: string | null) {
  // `pins: null` means the first load failed; a failed refresh keeps the pins already shown.
  const [list, setList] = useState<{ userId: string; pins: SidebarPin[] | null }>()
  const request = useRef<AbortController | null>(null)
  const refresh = useCallback(async () => {
    if (!userId) return
    request.current?.abort()
    const controller = new AbortController()
    request.current = controller
    try {
      const { pins } = await api<{ pins: SidebarPin[] }>(SIDEBAR_PINS_PATH, {
        signal: AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)]),
      })
      if (!controller.signal.aborted) setList({ userId, pins })
    } catch {
      if (controller.signal.aborted) return
      setList(prev => prev?.userId === userId ? prev : { userId, pins: null })
      notify.error(msg('Could not refresh sidebar pins.'))
    }
  }, [userId])

  useEffect(() => {
    if (!userId) return
    let active = true
    queueMicrotask(() => { if (active) void refresh() })
    window.addEventListener('focus', refresh)
    return () => {
      active = false
      request.current?.abort()
      window.removeEventListener('focus', refresh)
    }
  }, [refresh, userId])

  useDocumentChange(change => {
    if (change.type !== 'favorite' && change.type !== 'created') return refresh()
  })

  const setPinned = useCallback(async (id: string, pinned: boolean) => {
    await api(SIDEBAR_PINS_PATH + '/' + encodeURIComponent(id), { method: pinned ? 'PUT' : 'DELETE' })
    await refresh()
    notify.success(pinned ? msg('Pinned to your sidebar') : msg('Removed from your sidebar'))
  }, [refresh])

  const current = list?.userId === userId ? list : undefined
  return {
    pins: current?.pins ?? undefined,
    /** Whether the sidebar knows its pinned section, so what's below it doesn't jump when it appears. */
    pinsSettled: userId === null || current !== undefined,
    setPinned,
  }
}
