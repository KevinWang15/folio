import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '#shared/notifications.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import type { ActiveDocumentBridge } from '../assistant/folioTools.ts'
import { updateTreeItem, useDocumentChange } from './documentActions.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'

interface WorkspaceContextValue {
  spaces: SpaceSummary[]
  treesBySpace: Record<string, DocumentTreeNode[]>
  treeErrors: Record<string, boolean>
  notifications: NotificationsResponse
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
  activeDoc: ActiveDocumentBridge | null
  setActiveDoc: (bridge: ActiveDocumentBridge | null) => void
  refreshSpaces: () => Promise<SpaceSummary[]>
  loadTree: (spaceId: string) => Promise<DocumentTreeNode[]>
  refreshNotifications: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session } = useSession()
  const userId = session?.user?.id ?? null
  const [spaces, setSpaces] = useState<SpaceSummary[] | null>(null)
  const [treesBySpace, setTreesBySpace] = useState<Record<string, DocumentTreeNode[]>>({})
  const [treeErrors, setTreeErrors] = useState<Record<string, boolean>>({})
  const treeRequests = useRef(new Map<string, Promise<DocumentTreeNode[]>>())
  const [notifications, setNotifications] = useState<NotificationsResponse>({ unreadCount: 0, notifications: [] })
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeDoc, setActiveDoc] = useState<ActiveDocumentBridge | null>(null)
  const [sidebarWidth, setSidebarWidthState] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem('folio.sidebarWidth'))
      return Number.isFinite(saved) && saved >= 210 && saved <= 420 ? saved : 264
    } catch {
      return 264
    }
  })
  const [spaceOpenOverrides, setSpaceOpenOverrides] = useState<Record<string, boolean>>({})
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(() => new Set())

  const setSidebarWidth = useCallback((width: number) => {
    const clamped = Math.max(210, Math.min(420, Math.round(width)))
    setSidebarWidthState(clamped)
    try { localStorage.setItem('folio.sidebarWidth', String(clamped)) } catch { /* ignore */ }
  }, [])

  const refreshSpaces = useCallback(async () => {
    try {
      const res = await api<{ spaces: SpaceSummary[] }>(SPACES_PATH, { signal: AbortSignal.timeout(15_000) })
      setSpaces(res.spaces)
      setWorkspaceError(null)
      return res.spaces
    } catch (err) {
      if (!(err instanceof DOMException && err.name === 'AbortError')) {
        setWorkspaceError(err instanceof Error ? err.message : 'Failed to load workspace spaces.')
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

  const refreshNotifications = useCallback(async () => {
    if (!userId) {
      setNotifications({ unreadCount: 0, notifications: [] })
      return
    }
    try {
      setNotifications(await api<NotificationsResponse>(NOTIFICATIONS_PATH))
    } catch { /* ignore */ }
  }, [userId])

  // A failed sidebar refresh must never make a committed write look like a failed one.
  const refreshTree = useCallback(async (spaceId: string) => {
    try {
      await loadTree(spaceId, true)
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') throw err
      notify.warning('The change was saved, but the sidebar could not refresh. Reopen the space to refresh it.')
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
    void Promise.resolve().then(() => {
      if (!active) return
      setSpaces(null)
      setTreesBySpace({})
      setTreeErrors({})
      setNotifications({ unreadCount: 0, notifications: [] })
      setWorkspaceError(null)
      setSearchOpen(false)
      setSpaceOpenOverrides({})
      setExpandedDocs(new Set())
      if (!userId) return
      void refreshSpaces().then(list => {
        if (!active) return
        for (const sp of list.slice(0, 6)) void loadTree(sp.id).catch(() => undefined)
      })
      void refreshNotifications()
    })
    return () => { active = false; requests.clear() }
  }, [userId, refreshSpaces, loadTree, refreshNotifications])

  // Refresh notifications when window regains focus.
  useEffect(() => {
    if (!userId) return
    const onFocus = () => void refreshNotifications()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [userId, refreshNotifications])

  // Global Cmd+K / Ctrl+K shortcut for hybrid search (only while signed in)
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
      spaces: visibleSpaces,
      treesBySpace: visibleTrees,
      treeErrors,
      notifications,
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
      activeDoc,
      setActiveDoc,
      refreshSpaces,
      loadTree,
      refreshNotifications,
    }),
    [visibleSpaces, visibleTrees, treeErrors, notifications, spaces, workspaceError, searchOpen, sidebarWidth, setSidebarWidth, spaceOpenOverrides, expandedDocs, activeDoc, refreshSpaces, loadTree, refreshNotifications],
  )

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}
