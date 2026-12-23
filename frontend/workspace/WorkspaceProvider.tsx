import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DOCS_PATH, type CreateDocumentRequest, type DocumentDetail, type DocumentTreeNode } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '#shared/notifications.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import type { ActiveDocumentBridge } from '../assistant/folioTools.ts'
import { useSession } from '../session/SessionProvider.tsx'

interface WorkspaceContextValue {
  spaces: SpaceSummary[]
  treesBySpace: Record<string, DocumentTreeNode[]>
  notifications: NotificationsResponse
  workspaceError: string | null
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
  activeDoc: ActiveDocumentBridge | null
  setActiveDoc: (bridge: ActiveDocumentBridge | null) => void
  refreshSpaces: () => Promise<SpaceSummary[]>
  loadTree: (spaceId: string) => Promise<DocumentTreeNode[]>
  createDoc: (req: CreateDocumentRequest) => Promise<DocumentDetail>
  refreshNotifications: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session } = useSession()
  const userId = session?.user?.id ?? null
  const [spaces, setSpaces] = useState<SpaceSummary[]>([])
  const [treesBySpace, setTreesBySpace] = useState<Record<string, DocumentTreeNode[]>>({})
  const [notifications, setNotifications] = useState<NotificationsResponse>({ unreadCount: 0, notifications: [] })
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [searchOpen, setSearchOpen] = useState(false)
  const [activeDoc, setActiveDoc] = useState<ActiveDocumentBridge | null>(null)

  const refreshSpaces = useCallback(async () => {
    try {
      const res = await api<{ spaces: SpaceSummary[] }>(SPACES_PATH)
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

  const loadTree = useCallback(async (spaceId: string) => {
    const res = await api<{ tree: DocumentTreeNode[] }>(`${SPACES_PATH}/${encodeURIComponent(spaceId)}/tree`)
    setTreesBySpace(prev => ({ ...prev, [spaceId]: res.tree }))
    return res.tree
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

  const createDoc = useCallback(async (req: CreateDocumentRequest) => {
    const created = await api<DocumentDetail>(DOCS_PATH, { method: 'POST', body: req })
    await loadTree(req.spaceId)
    return created
  }, [loadTree])

  // Wipe and reload all workspace state whenever the signed-in user identity changes.
  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      setSpaces([])
      setTreesBySpace({})
      setNotifications({ unreadCount: 0, notifications: [] })
      setWorkspaceError(null)
      if (!userId) return
      void refreshSpaces().then(list => {
        if (!active) return
        for (const sp of list.slice(0, 6)) void loadTree(sp.id).catch(() => undefined)
      })
      void refreshNotifications()
    })
    return () => { active = false }
  }, [userId, refreshSpaces, loadTree, refreshNotifications])

  // Refresh notifications when window regains focus.
  useEffect(() => {
    if (!userId) return
    const onFocus = () => void refreshNotifications()
    window.addEventListener('focus', onFocus)
    return () => window.removeEventListener('focus', onFocus)
  }, [userId, refreshNotifications])

  // Global Cmd+K / Ctrl+K shortcut for hybrid search
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setSearchOpen(prev => !prev)
      }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [])

  const visibleSpaces = useMemo(() => (userId ? spaces : []), [userId, spaces])
  const visibleTrees = useMemo(() => (userId ? treesBySpace : {}), [userId, treesBySpace])

  const value = useMemo(
    () => ({
      spaces: visibleSpaces,
      treesBySpace: visibleTrees,
      notifications,
      workspaceError,
      searchOpen,
      setSearchOpen,
      activeDoc,
      setActiveDoc,
      refreshSpaces,
      loadTree,
      createDoc,
      refreshNotifications,
    }),
    [visibleSpaces, visibleTrees, notifications, workspaceError, searchOpen, activeDoc, refreshSpaces, loadTree, createDoc, refreshNotifications],
  )

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}
