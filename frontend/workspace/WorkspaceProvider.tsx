import { msg } from '../i18n/messages.ts'
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { api, errorMessage, isAbortError } from '../api.ts'
import { setActiveDocument } from './activeDocument.ts'
import { updateTreeItem, useDocumentChange } from './documentActions.ts'
import { readStored, writeStored } from '../lib/browserStorage.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { setSearchOpener } from './searchOpener.ts'
import { PRELOADED_TREES, SIDEBAR_WIDTH } from './sidebarSpaces.ts'
import { useSidebarPins } from './useSidebarPins.ts'

interface WorkspaceContextValue extends ReturnType<typeof useSidebarPins> {
  spaces: SpaceSummary[]
  treesBySpace: Record<string, DocumentTreeNode[]>
  treeErrors: Record<string, boolean>
  loadingSpaces: boolean
  workspaceError: string | null
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
  sidebarWidth: number
  setSidebarWidth: (width: number) => void
  spaceOpenOverrides: Record<string, boolean>
  setSpaceOpenOverrides: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
  expandedDocs: Set<string>
  setExpandedDocs: React.Dispatch<React.SetStateAction<Set<string>>>
  refreshSpaces: () => Promise<SpaceSummary[]>
  loadTree: (spaceId: string) => Promise<DocumentTreeNode[]>
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)
const clampSidebar = (width: number) => Math.max(SIDEBAR_WIDTH.min, Math.min(SIDEBAR_WIDTH.max, Math.round(width)))

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session, canGlobal } = useSession()
  const userId = session?.user?.id ?? null
  const { pins, pinsSettled, setPinned } = useSidebarPins(canGlobal('favorite.read') ? userId : null)
  const [spaces, setSpaces] = useState<SpaceSummary[] | null>(null)
  const [treesBySpace, setTreesBySpace] = useState<Record<string, DocumentTreeNode[]>>({})
  const [treeErrors, setTreeErrors] = useState<Record<string, boolean>>({})
  const treeRequests = useRef(new Map<string, Promise<DocumentTreeNode[]>>())
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [sidebarWidth, setSidebarWidthState] = useState<number>(() => {
    const saved = Number(readStored('folio.sidebarWidth'))
    return Number.isFinite(saved) && saved === clampSidebar(saved) ? saved : SIDEBAR_WIDTH.initial
  })
  const [spaceOpenOverrides, setSpaceOpenOverrides] = useState<Record<string, boolean>>({})
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(() => new Set())

  const setSidebarWidth = useCallback((width: number) => {
    const clamped = clampSidebar(width)
    setSidebarWidthState(clamped)
    writeStored('folio.sidebarWidth', String(clamped))
  }, [])

  const spacesRequest = useRef<AbortController | null>(null)
  const refreshSpaces = useCallback(async () => {
    spacesRequest.current?.abort()
    const controller = new AbortController()
    spacesRequest.current = controller
    try {
      const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(15_000)])
      const res = await api<{ spaces: SpaceSummary[] }>(SPACES_PATH, { signal })
      if (controller.signal.aborted) return []
      setSpaces(res.spaces)
      setWorkspaceError(null)
      return res.spaces
    } catch (err) {
      if (!controller.signal.aborted && !isAbortError(err)) {
        setWorkspaceError(errorMessage(err, msg('Failed to load workspace spaces.')))
      }
      return []
    }
  }, [])

  // Preloading, expanding a space and visiting it can all request the same tree.
  // A refresh after a write supersedes any read that started before the write.
  const loadTree = useCallback((spaceId: string, fresh = false) => {
    const requests = treeRequests.current
    const current = requests.get(spaceId)
    if (current && !fresh) return current
    setTreeErrors(prev => prev[spaceId] ? { ...prev, [spaceId]: false } : prev)
    const request = api<{ tree: DocumentTreeNode[] }>(`${SPACES_PATH}/${encodeURIComponent(spaceId)}/tree`, {
      signal: AbortSignal.timeout(15_000),
    }).then(({ tree }) => {
      if (requests.get(spaceId) === request) setTreesBySpace(prev => ({ ...prev, [spaceId]: tree }))
      return tree
    }).catch(err => {
      if (requests.get(spaceId) === request) setTreeErrors(prev => ({ ...prev, [spaceId]: true }))
      throw err
    }).finally(() => {
      if (requests.get(spaceId) === request) requests.delete(spaceId)
    })
    requests.set(spaceId, request)
    return request
  }, [])

  // A failed sidebar refresh must never make a committed write look like a failed one.
  const refreshTree = useCallback(async (spaceId: string) => {
    try {
      await loadTree(spaceId, true)
    } catch (err) {
      if (isAbortError(err)) throw err
      notify.warning(msg('The change was saved, but the sidebar could not refresh. Reopen the space to refresh it.'))
    }
  }, [loadTree])

  useDocumentChange(async change => {
    if (change.type === 'refresh') return
    if (change.type === 'favorite' || change.type === 'renamed') {
      const { spaceId } = change
      setTreesBySpace(prev => {
        if (!prev[spaceId]) return prev
        const tree = updateTreeItem(prev[spaceId], change)
        return tree === prev[spaceId] ? prev : { ...prev, [spaceId]: tree }
      })
      if (treeRequests.current.has(spaceId)) await refreshTree(spaceId)
      return
    }
    const affected = new Set([change.spaceId])
    if (change.type === 'moved') affected.add(change.destination.spaceId)
    if (change.type !== 'moved' || affected.size > 1) void refreshSpaces()
    await Promise.all((spaces ?? []).filter(space => affected.has(space.id)).map(space => refreshTree(space.id)))
  })

  // Wipe and reload all workspace state whenever the signed-in user identity changes.
  useEffect(() => {
    const requests = treeRequests.current
    let active = true
    queueMicrotask(() => {
      if (!active) return
      setSpaces(null)
      setTreesBySpace({})
      setTreeErrors({})
      setWorkspaceError(null)
      setSearchOpen(false)
      setActiveDocument(null)
      setSpaceOpenOverrides({})
      setExpandedDocs(new Set())
      if (!userId) return
      void refreshSpaces().then(list => {
        if (!active) return
        for (const sp of list.slice(0, PRELOADED_TREES)) void loadTree(sp.id).catch(() => undefined)
      })
    })
    return () => {
      active = false
      spacesRequest.current?.abort()
      requests.clear()
    }
  }, [userId, refreshSpaces, loadTree])

  useEffect(() => {
    if (!userId) return
    setSearchOpener(() => setSearchOpen(true))
    return () => setSearchOpener(null)
  }, [userId])

  // Cmd+K or Ctrl+K opens search while someone is signed in.
  useEffect(() => {
    if (!userId) return
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(prev => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [userId])

  const visibleSpaces = useMemo(() => (userId && spaces ? spaces : []), [userId, spaces])
  const visibleTrees = useMemo(() => (userId ? treesBySpace : {}), [userId, treesBySpace])

  const value = useMemo(
    () => ({
      pins, pinsSettled, setPinned,
      spaces: visibleSpaces,
      treesBySpace: visibleTrees,
      treeErrors,
      loadingSpaces: spaces === null && !workspaceError,
      workspaceError,
      searchOpen,
      setSearchOpen,
      sidebarWidth,
      setSidebarWidth,
      spaceOpenOverrides,
      setSpaceOpenOverrides,
      expandedDocs,
      setExpandedDocs,
      refreshSpaces,
      loadTree,
    }),
    [pins, pinsSettled, setPinned, visibleSpaces, visibleTrees, treeErrors, spaces, workspaceError, searchOpen, sidebarWidth, setSidebarWidth, spaceOpenOverrides, expandedDocs, refreshSpaces, loadTree],
  )

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}
