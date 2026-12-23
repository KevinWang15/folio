import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { DOCS_PATH, type CreateDocumentRequest, type DocumentDetail, type DocumentTreeNode } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH, type NotificationsResponse } from '#shared/notifications.ts'
import { SPACES_PATH, type SpaceSummary } from '#shared/spaces.ts'
import { api } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'

interface WorkspaceContextValue {
  spaces: SpaceSummary[]
  treesBySpace: Record<string, DocumentTreeNode[]>
  notifications: NotificationsResponse
  searchOpen: boolean
  setSearchOpen: (open: boolean) => void
  askOpen: boolean
  setAskOpen: (open: boolean) => void
  askDocContext: { documentId: string; title: string; onApplyPatch?: (patch: string, asSuggestion: boolean) => void } | null
  setAskDocContext: (ctx: { documentId: string; title: string; onApplyPatch?: (patch: string, asSuggestion: boolean) => void } | null) => void
  refreshSpaces: () => Promise<SpaceSummary[]>
  loadTree: (spaceId: string) => Promise<DocumentTreeNode[]>
  createDoc: (req: CreateDocumentRequest) => Promise<DocumentDetail>
  refreshNotifications: () => Promise<void>
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null)

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session } = useSession()
  const [spaces, setSpaces] = useState<SpaceSummary[]>([])
  const [treesBySpace, setTreesBySpace] = useState<Record<string, DocumentTreeNode[]>>({})
  const [notifications, setNotifications] = useState<NotificationsResponse>({ unreadCount: 0, notifications: [] })
  const [searchOpen, setSearchOpen] = useState(false)
  const [askOpen, setAskOpen] = useState(false)
  const [askDocContext, setAskDocContext] = useState<WorkspaceContextValue['askDocContext']>(null)

  const refreshSpaces = useCallback(async () => {
    try {
      const res = await api<{ spaces: SpaceSummary[] }>(SPACES_PATH)
      setSpaces(res.spaces)
      return res.spaces
    } catch {
      return []
    }
  }, [])

  const loadTree = useCallback(async (spaceId: string) => {
    const res = await api<{ tree: DocumentTreeNode[] }>(`${SPACES_PATH}/${encodeURIComponent(spaceId)}/tree`)
    setTreesBySpace(prev => ({ ...prev, [spaceId]: res.tree }))
    return res.tree
  }, [])

  const refreshNotifications = useCallback(async () => {
    if (!session?.user) {
      setNotifications({ unreadCount: 0, notifications: [] })
      return
    }
    try {
      setNotifications(await api<NotificationsResponse>(NOTIFICATIONS_PATH))
    } catch { /* ignore */ }
  }, [session?.user])

  const createDoc = useCallback(async (req: CreateDocumentRequest) => {
    const created = await api<DocumentDetail>(DOCS_PATH, { method: 'POST', body: req })
    await loadTree(req.spaceId)
    return created
  }, [loadTree])

  useEffect(() => {
    if (!session?.user) return
    let active = true
    void Promise.resolve().then(() => {
      if (!active) return
      void refreshSpaces().then(list => {
        if (!active) return
        for (const sp of list.slice(0, 6)) void loadTree(sp.id).catch(() => undefined)
      })
      void refreshNotifications()
    })
    return () => { active = false }
  }, [session?.user, refreshSpaces, loadTree, refreshNotifications])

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

  const visibleSpaces = useMemo(() => (session?.user ? spaces : []), [session?.user, spaces])
  const visibleTrees = useMemo(() => (session?.user ? treesBySpace : {}), [session?.user, treesBySpace])

  const value = useMemo(
    () => ({
      spaces: visibleSpaces,
      treesBySpace: visibleTrees,
      notifications,
      searchOpen,
      setSearchOpen,
      askOpen,
      setAskOpen,
      askDocContext,
      setAskDocContext,
      refreshSpaces,
      loadTree,
      createDoc,
      refreshNotifications,
    }),
    [visibleSpaces, visibleTrees, notifications, searchOpen, askOpen, askDocContext, refreshSpaces, loadTree, createDoc, refreshNotifications],
  )

  return <WorkspaceContext value={value}>{children}</WorkspaceContext>
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext)
  if (!ctx) throw new Error('useWorkspace must be used inside WorkspaceProvider')
  return ctx
}
