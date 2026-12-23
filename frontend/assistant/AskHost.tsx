import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useSession } from '../session/SessionProvider.tsx'
import { AskHostContext } from './askHost.ts'

const LazyAskRoot = lazy(() => import('./AskRoot.tsx'))

let nextSlotId = 1
let nextPageReqId = 1

/**
 * Lazily loads `@kevinwang15/byok-ai`, `@ai-sdk/openai`, `@assistant-ui/react`, and Markora answer
 * components ONLY on first assistant use (opening Ask AI or visiting `/ask`), then keeps a single
 * `<AskAIProvider>` mounted across route transitions so streaming answers never interrupt.
 */
export function AskHostProvider({ children }: { children: ReactNode }) {
  const { session } = useSession()
  const canUseAi = Boolean(session?.user && session.abilities.global.includes('ai.use'))
  const [activated, setActivated] = useState(false)
  const [floatingOpen, setFloatingOpen] = useState(false)
  const [embeddedSlots, setEmbeddedSlots] = useState<Array<{ id: number; el: HTMLDivElement }>>([])
  const [requestedPage, setRequestedPage] = useState<{ id: number; page: 'chat' | 'settings' | 'history' } | null>(null)
  const launcherRef = useRef<HTMLElement | null>(null)

  const activate = useCallback(() => {
    if (canUseAi) setActivated(true)
  }, [canUseAi])

  const openFloating = useCallback(
    (options?: { page?: 'chat' | 'settings' | 'history' }) => {
      if (!canUseAi) return
      setActivated(true)
      setFloatingOpen(true)
      if (options?.page) {
        setRequestedPage({ id: nextPageReqId++, page: options.page })
      }
    },
    [canUseAi],
  )

  const closeFloating = useCallback(() => {
    setFloatingOpen(false)
    requestAnimationFrame(() => launcherRef.current?.focus())
  }, [])

  const toggleFloating = useCallback(() => {
    if (!canUseAi) return
    setActivated(true)
    setFloatingOpen(prev => {
      if (prev) requestAnimationFrame(() => launcherRef.current?.focus())
      return !prev
    })
  }, [canUseAi])

  const acquireEmbeddedSlot = useCallback((el: HTMLDivElement) => {
    const id = nextSlotId++
    setActivated(true)
    setFloatingOpen(false)
    setEmbeddedSlots(prev => [...prev, { id, el }])
    return () => {
      setEmbeddedSlots(prev => prev.filter(item => item.id !== id))
    }
  }, [])

  const setLauncherElement = useCallback((el: HTMLElement | null) => {
    launcherRef.current = el
  }, [])

  const handlePageHandled = useCallback((id: number) => {
    setRequestedPage(curr => (curr?.id === id ? null : curr))
  }, [])

  // Keyboard shortcut: Mod+Shift+A toggles Ask AI anywhere in the app
  useEffect(() => {
    if (!canUseAi) return
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.shiftKey && e.key.toLowerCase() === 'a') {
        e.preventDefault()
        toggleFloating()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canUseAi, toggleFloating])

  const embeddedSlot = embeddedSlots.at(-1)?.el ?? null

  const value = useMemo(
    () => ({
      openFloating,
      closeFloating,
      toggleFloating,
      floatingOpen: floatingOpen && embeddedSlot === null,
      acquireEmbeddedSlot,
      setLauncherElement,
      activate,
    }),
    [openFloating, closeFloating, toggleFloating, floatingOpen, embeddedSlot, acquireEmbeddedSlot, setLauncherElement, activate],
  )

  return (
    <AskHostContext.Provider value={value}>
      {children}
      {activated && canUseAi && (
        <Suspense fallback={null}>
          <LazyAskRoot
            embeddedSlot={embeddedSlot}
            floatingOpen={floatingOpen}
            requestedPage={requestedPage}
            onPageHandled={handlePageHandled}
            onCloseFloating={closeFloating}
          />
        </Suspense>
      )}
    </AskHostContext.Provider>
  )
}
