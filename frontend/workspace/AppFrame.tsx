import { useCallback, useEffect, useRef, useState, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { Link, useLinkClickHandler, useLocation, useNavigate, type LinkProps } from 'react-router'
import { docPath, type DocumentTreeNode } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH } from '#shared/notifications.ts'
import { api, isAbortError } from '../api.ts'
import { syncPreferences } from '../lib/preferences.ts'
import { preventFileNavigation } from '../components/useFileDrop.tsx'
import { useAskHost } from '../assistant/askHost.ts'
import { withBase } from '../lib/base.ts'
import { notify } from '../lib/notify.ts'
import { cx, formatRelativeTime } from '../lib/utils.ts'
import { renderHook, useHookValue } from '../plugins/registry.ts'
import type { RenderItem, SidebarNavItem } from '../plugins/types.ts'
import { GlobalSearchDialog } from '../search/GlobalSearchDialog.tsx'
import { ImpersonationBanner } from '../session/ImpersonationBanner.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { ErrorBoundary } from '../ui/ErrorBoundary.tsx'
import { ActionButton, Avatar, Badge, Button, confirm, EmptyState, FloatingMenu, FolioMark, Icon, IconButton, Modal, type MenuEntry } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { drivePaths, driveViews } from './driveViews.ts'
import { driveChanged } from '../pages/useDriveData.ts'
import { documentMenuKey, newPageKey } from './documentActions.ts'
import { ThemeToggle } from './ThemeToggle.tsx'
import { usePageImport } from './usePageImport.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'

const IS_APPLE = typeof navigator !== 'undefined' && /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
const SEARCH_KBD = IS_APPLE ? '⌘K' : 'Ctrl K'
const ASK_KBD = IS_APPLE ? '⌘⇧A' : 'Ctrl+Shift+A'
const FIND_KBD = IS_APPLE ? '⌘F' : 'Ctrl+F'

function readStoredCollapsed(): boolean {
  try {
    const val = localStorage.getItem('folio.sidebar')
    return val === '1' || val === 'collapsed'
  } catch {
    return false
  }
}

const DOUBLE_CLICK_MS = 300

function plainClick(event: MouseEvent) {
  return event.button === 0 && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
}

// Following the first click can unmount the sidebar before the browser delivers dblclick.
// Only defer mouse clicks on expandable links. Keep native link and touch behavior elsewhere.
function TreeLink({ to, onNavigate, onToggle, ...props }: LinkProps & {
  onNavigate?: () => void
  onToggle?: () => void
}) {
  const follow = useLinkClickHandler(to)
  const location = useLocation()
  const timer = useRef<number | undefined>(undefined)
  const cancel = useCallback(() => window.clearTimeout(timer.current), [])
  useEffect(() => cancel, [cancel, location.key])

  return (
    <Link
      {...props}
      to={to}
      className="fl-tree__label"
      onBlur={cancel}
      onKeyDown={cancel}
      onMouseDown={cancel}
      onClick={event => {
        cancel()
        if (!plainClick(event)) return
        const native = event.nativeEvent
        if (!onToggle || event.detail === 0 || ('pointerType' in native && native.pointerType === 'touch')) {
          onNavigate?.()
          return
        }
        event.preventDefault()
        if (event.detail !== 1) return
        timer.current = window.setTimeout(() => {
          onNavigate?.()
          follow(event)
        }, DOUBLE_CLICK_MS)
      }}
      onDoubleClick={event => {
        if (!onToggle || !plainClick(event)) return
        event.preventDefault()
        cancel()
        onToggle()
      }}
    />
  )
}

function DocTreeBranch({
  nodes,
  depth,
  activeDocId,
  expanded,
  onToggle,
  onCreateChild,
  bindImport,
  onContextMenu,
  onNavigate,
}: {
  nodes: readonly DocumentTreeNode[]
  depth: number
  activeDocId?: string
  expanded: Set<string>
  onToggle: (id: string) => void
  bindImport: (node: DocumentTreeNode) => HTMLAttributes<HTMLDivElement>
  onCreateChild: (node: DocumentTreeNode) => Promise<void>
  onContextMenu: (e: MouseEvent, node: DocumentTreeNode) => void
  onNavigate?: () => void
}) {
  return (
    <div className="fl-tree" role="group">
      {nodes.map(node => {
        const hasChildren = node.children.length > 0
        const isOpen = expanded.has(node.id)
        const active = activeDocId === node.id
        const hasActions = node.canCreateChild || node.canDuplicate || node.canDelete
        return (
          <div key={node.id} role="treeitem" aria-expanded={hasChildren ? isOpen : undefined} aria-selected={active}>
            <div
              className={cx('fl-tree__row', active && 'is-active')}
              style={{ paddingLeft: 6 + depth * 14 }}
              {...bindImport(node)}
              onContextMenu={e => {
                if (!hasActions) return
                e.preventDefault()
                onContextMenu(e, node)
              }}
            >
              <button
                type="button"
                className="fl-tree__caret"
                aria-label={hasChildren ? (isOpen ? `Collapse ${node.title}` : `Expand ${node.title}`) : undefined}
                aria-hidden={!hasChildren}
                tabIndex={hasChildren ? 0 : -1}
                onClick={e => {
                  e.stopPropagation()
                  if (hasChildren) onToggle(node.id)
                }}
              >
                {hasChildren && <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} />}
              </button>
              <Icon name={node.docType === 'folder' ? 'folder' : 'file'} size={14} />
              <TreeLink
                to={`/docs/${node.id}`}
                aria-current={active ? 'page' : undefined}
                title={hasChildren ? `${node.title} · Double-click to ${isOpen ? 'collapse' : 'expand'}` : node.title}
                onNavigate={onNavigate}
                onToggle={hasChildren ? () => onToggle(node.id) : undefined}
              >
                {node.title}
              </TreeLink>
              {hasActions && (
                <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                  {node.canCreateChild && (
                    <IconButton
                      icon="plus"
                      label="New subpage"
                      showSharedBusy
                      actionKey={newPageKey(node.spaceId, node.id)}
                      size="sm"
                      onClick={() => onCreateChild(node)}
                    />
                  )}
                  <IconButton
                    icon="more"
                    label="Document actions"
                    showSharedBusy
                    actionKey={documentMenuKey(node.id)}
                    size="sm"
                    onClick={e => onContextMenu(e, node)}
                  />
                </div>
              )}
            </div>
            {hasChildren && isOpen && (
              <DocTreeBranch
                nodes={node.children}
                depth={depth + 1}
                activeDocId={activeDocId}
                expanded={expanded}
                onToggle={onToggle}
                bindImport={bindImport}
                onCreateChild={onCreateChild}
                onContextMenu={onContextMenu}
                onNavigate={onNavigate}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}

export function AppFrame({
  topbarLeft,
  topbarRight,
  activeDocId,
  children,
}: {
  topbarLeft?: ReactNode
  topbarRight?: ReactNode
  activeDocId?: string
  children: ReactNode
}) {
  const { session, signOut, canGlobal, canAnyOrg } = useSession()
  const {
    spaces,
    loadingSpaces,
    workspaceError,
    refreshSpaces,
    treesBySpace,
    treeErrors,
    notifications,
    searchOpen,
    setSearchOpen,
    sidebarWidth,
    setSidebarWidth,
    spaceOpenOverrides,
    setSpaceOpenOverrides,
    expandedDocs,
    setExpandedDocs,
    loadTree,
    refreshTree,
    createDoc,
    refreshNotifications,
  } = useWorkspace()
  const askHost = useAskHost()
  const importing = usePageImport()
  const location = useLocation()
  const navigate = useNavigate()

  const [collapsed, setCollapsed] = useState(readStoredCollapsed)
  const [mobileNavOpenPath, setMobileNavOpenPath] = useState<string | null>(null)
  const mobileNavOpen = mobileNavOpenPath === location.pathname
  const setMobileNavOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    setMobileNavOpenPath(prev => {
      const isOpen = prev === location.pathname
      const target = typeof next === 'function' ? next(isOpen) : next
      return target ? location.pathname : null
    })
  }
  const [dragging, setDragging] = useState(false)
  const [menuState, setMenuState] = useState<{ anchor: { x: number; y: number; element?: Element | null }; node: DocumentTreeNode } | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const treeRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    const onHydrated = () => setCollapsed(readStoredCollapsed())
    window.addEventListener('folio:settings-hydrated', onHydrated)
    return () => window.removeEventListener('folio:settings-hydrated', onHydrated)
  }, [])

  // Global `?` shortcut for Keyboard Shortcuts cheatsheet (when not editing text).
  useEffect(() => {
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key !== '?' || e.metaKey || e.ctrlKey || e.altKey) return
      const target = e.target as HTMLElement | null
      if (target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.tagName === 'SELECT' || target.isContentEditable)) {
        return
      }
      e.preventDefault()
      setShortcutsOpen(v => !v)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  // Reveal a new document or moved path once. Refreshes should respect manual collapses.
  const revealedPath = useRef<string | null>(null)
  useEffect(() => {
    if (!activeDocId) {
      revealedPath.current = null
      return
    }
    const findPath = (nodes: readonly DocumentTreeNode[], target: string, trail: string[] = []): string[] | null => {
      for (const n of nodes) {
        if (n.id === target) return trail
        const nested = findPath(n.children, target, [...trail, n.id])
        if (nested) return nested
      }
      return null
    }
    for (const [spaceId, nodes] of Object.entries(treesBySpace)) {
      const ancestors = findPath(nodes, activeDocId)
      if (!ancestors) continue
      const path = [spaceId, ...ancestors, activeDocId].join('/')
      if (revealedPath.current === path) return
      revealedPath.current = path
      setSpaceOpenOverrides(prev => (prev[spaceId] === true ? prev : { ...prev, [spaceId]: true }))
      if (ancestors.length > 0) {
        setExpandedDocs(prev => {
          if (ancestors.every(id => prev.has(id))) return prev
          const next = new Set(prev)
          for (const id of ancestors) next.add(id)
          return next
        })
      }
      return
    }
    revealedPath.current = null
  }, [activeDocId, treesBySpace, setSpaceOpenOverrides, setExpandedDocs])

  const sidebarToggle = usePendingAction('toggle-sidebar')
  const toggleCollapsed = () => sidebarToggle.run(() => {
    const next = !collapsed
    setCollapsed(next)
    try { localStorage.setItem('folio.sidebar', next ? 'collapsed' : 'open') } catch { /* ignore */ }
    if (session?.user) {
      return syncPreferences({ sidebarCollapsed: next })
    }
  })

  const onResizePointerDown = (e: ReactPointerEvent<HTMLDivElement>) => {
    e.preventDefault()
    e.currentTarget.setPointerCapture(e.pointerId)
    setDragging(true)
  }

  const onResizePointerMove = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (!dragging) return
    setSidebarWidth(e.clientX)
  }

  const onResizePointerUp = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (dragging) {
      setDragging(false)
      if (e.currentTarget.hasPointerCapture(e.pointerId)) {
        e.currentTarget.releasePointerCapture(e.pointerId)
      }
    }
  }

  const onResizeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 32 : 12
    if (e.key === 'ArrowLeft') { e.preventDefault(); setSidebarWidth(sidebarWidth - step) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); setSidebarWidth(sidebarWidth + step) }
    else if (e.key === 'Home') { e.preventDefault(); setSidebarWidth(200) }
    else if (e.key === 'End') { e.preventDefault(); setSidebarWidth(420) }
    else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed() }
  }

  // WAI-ARIA TreeView keyboard navigation (ArrowUp/Down/Left/Right/Home/End) on Knowledge Spaces tree.
  const onTreeKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    const root = treeRef.current
    if (!root) return
    const target = e.target as HTMLElement | null
    if (!target) return
    const links = Array.from(root.querySelectorAll<HTMLAnchorElement>('a.fl-tree__label'))
    const currentItem = target.closest<HTMLElement>('[role="treeitem"]')
    const currentLink = currentItem?.querySelector<HTMLAnchorElement>(':scope > .fl-tree__row > a.fl-tree__label') ?? null
    const idx = currentLink ? links.indexOf(currentLink) : -1
    if (idx < 0) return

    if (e.key === 'ArrowDown') {
      e.preventDefault()
      links[Math.min(links.length - 1, idx + 1)]?.focus()
    } else if (e.key === 'ArrowUp') {
      e.preventDefault()
      links[Math.max(0, idx - 1)]?.focus()
    } else if (e.key === 'Home') {
      e.preventDefault()
      links[0]?.focus()
    } else if (e.key === 'End') {
      e.preventDefault()
      links[links.length - 1]?.focus()
    } else if (e.key === 'ArrowRight' && currentItem) {
      const expandedState = currentItem.getAttribute('aria-expanded')
      if (expandedState === 'false') {
        e.preventDefault()
        currentItem.querySelector<HTMLButtonElement>(':scope > .fl-tree__row > .fl-tree__caret')?.click()
      } else if (expandedState === 'true') {
        e.preventDefault()
        links[Math.min(links.length - 1, idx + 1)]?.focus()
      }
    } else if (e.key === 'ArrowLeft' && currentItem) {
      const expandedState = currentItem.getAttribute('aria-expanded')
      if (expandedState === 'true') {
        e.preventDefault()
        currentItem.querySelector<HTMLButtonElement>(':scope > .fl-tree__row > .fl-tree__caret')?.click()
      } else {
        const parentItem = currentItem.parentElement?.closest<HTMLElement>('[role="treeitem"]')
        const parentLink = parentItem?.querySelector<HTMLAnchorElement>(':scope > .fl-tree__row > a.fl-tree__label')
        if (parentLink) {
          e.preventDefault()
          parentLink.focus()
        }
      }
    }
  }

  const isSpaceOpen = useCallback(
    (spaceId: string, kind: 'personal' | 'wiki') => {
      if (Object.hasOwn(spaceOpenOverrides, spaceId)) return Boolean(spaceOpenOverrides[spaceId])
      return kind === 'wiki' && (treesBySpace[spaceId]?.length ?? 0) > 0
    },
    [spaceOpenOverrides, treesBySpace],
  )

  const toggleSpace = useCallback((spaceId: string, currentlyOpen: boolean) => {
    const nextOpen = !currentlyOpen
    setSpaceOpenOverrides(prev => ({ ...prev, [spaceId]: nextOpen }))
    if (nextOpen) {
      void loadTree(spaceId).catch(() => undefined)
    }
  }, [loadTree, setSpaceOpenOverrides])

  const handleCreateInSpace = async (spaceId: string, parentId: string | null = null) => {
    try {
      const doc = await createDoc({ spaceId, parentId, title: 'Untitled' })
      if (parentId) setExpandedDocs(prev => new Set(prev).add(parentId))
      setSpaceOpenOverrides(prev => ({ ...prev, [spaceId]: true }))
      navigate(`/docs/${doc.id}`)
      notify.success('Created new document')
    } catch (err) {
      notify.error(err instanceof Error ? err.message : 'Could not create document')
    }
  }

  const docMenuEntries: MenuEntry[] = menuState
    ? [
        {
          kind: 'item',
          id: 'subpage',
          disabled: !menuState.node.canCreateChild,
          actionKey: newPageKey(menuState.node.spaceId, menuState.node.id),
          label: 'Add subpage',
          icon: 'plus',
          onSelect: () => handleCreateInSpace(menuState.node.spaceId, menuState.node.id),
        },
        {
          kind: 'item',
          id: 'duplicate',
          disabled: !menuState.node.canDuplicate,
          actionKey: documentMenuKey(menuState.node.id),
          label: 'Duplicate',
          icon: 'copy',
          onSelect: async () => {
            try {
              const copy = await api<{ id: string }>(`${docPath(menuState.node.id)}/duplicate`, { method: 'POST' })
              await refreshTree(menuState.node.spaceId)
              navigate(`/docs/${copy.id}`)
              notify.success('Document duplicated')
            } catch (err) {
              notify.error(err instanceof Error ? err.message : 'Failed to duplicate')
            }
          },
        },
        {
          kind: 'item',
          id: 'export-md',
          label: 'Export Markdown (.md)',
          icon: 'download',
          onSelect: () => {
            window.open(withBase(`${docPath(menuState.node.id)}/export?format=md`), '_blank', 'noopener,noreferrer')
          },
        },
        { kind: 'sep', id: 'sep1' },
        {
          kind: 'item',
          id: 'trash',
          disabled: !menuState.node.canDelete,
          actionKey: documentMenuKey(menuState.node.id),
          label: 'Move to Trash',
          icon: 'trash',
          danger: true,
          onSelect: async () => {
            const target = menuState.node
            const ok = await confirm({
              title: 'Move to Trash',
              message: `Move "${target.title}" (and any nested subpages) to Trash? You can restore it later from Trash.`,
              confirmLabel: 'Move to Trash',
              tone: 'danger',
            })
            if (!ok) return
            try {
              await api(docPath(target.id), { method: 'DELETE' })
              driveChanged()
              await refreshTree(target.spaceId)
              notify.success('Moved to Trash')
              if (activeDocId === target.id) navigate('/')
            } catch (err) {
              notify.error(err instanceof Error ? err.message : 'Failed to delete')
            }
          },
        },
      ]
    : []

  const canUseAi = canGlobal('ai.use')
  const showAskFloatingButton = Boolean(session?.user && canUseAi && location.pathname !== '/ask')

  const defaultNavItems: SidebarNavItem[] = [
    ...(session?.user ? [{ id: 'home', to: '/', label: 'Home', group: 'main' as const, icon: 'home' as const }] : []),
    ...(session?.user ? drivePaths.filter(id => id !== 'favorites' || canGlobal('favorite.read')).map(id => ({
      id, to: '/' + id, group: 'main' as const, ...driveViews[id],
    })) : []),
    ...(session?.user && canUseAi ? [{ id: 'ask', to: '/ask', label: 'Ask AI', group: 'main' as const, icon: 'sparkles' as const }] : []),
    { id: 'plugins', to: '/plugins', label: 'Plugins', group: 'admin', icon: 'puzzle' },
    ...(session?.user ? [{ id: 'settings', to: '/settings', label: 'Settings', group: 'admin' as const, icon: 'settings' as const }] : []),
    ...(canGlobal('user.read') || canGlobal('role.read')
      ? [{ id: 'access', to: '/admin/access', label: 'Access & RBAC', group: 'admin' as const, icon: 'shield' as const }]
      : []),
    ...(canAnyOrg('org.read')
      ? [{ id: 'org', to: '/admin/org', label: 'Organizations', group: 'admin' as const, icon: 'org' as const }]
      : []),
    ...(canGlobal('group.read') || session?.canReadManagedGroups
      ? [{ id: 'groups', to: '/admin/groups', label: 'Groups', group: 'admin' as const, icon: 'users' as const }]
      : []),
    ...(canGlobal('audit.read')
      ? [{ id: 'audit', to: '/admin/audit', label: 'Audit Log', group: 'admin' as const, icon: 'history' as const }]
      : []),
  ]
  const navItems = useHookValue('shell.sidebarItems', defaultNavItems, items => items)
  const extraTopbarActions = useHookValue('shell.topbarActions', [] as RenderItem[], items => items)
  const pluginOverlays = useHookValue('shell.overlays', [] as RenderItem[], items => items)

  const defaultSidebar = (
    <aside
      aria-label="Workspace navigation"
      className={cx('fl-sidebar', collapsed && 'fl-sidebar--collapsed', mobileNavOpen && 'is-mobile-open')}
      style={!collapsed ? { width: sidebarWidth } : undefined}
    >
      <div className="fl-sidebar__head">
        <Link to="/" className="fl-sidebar__brand" onClick={() => setMobileNavOpen(false)}>
          <FolioMark size={24} />
          {!collapsed && <span>Folio</span>}
        </Link>
        <IconButton
          icon={mobileNavOpen ? 'close' : 'sidebar'}
          busy={!mobileNavOpen && sidebarToggle.busy}
          label={mobileNavOpen ? 'Close navigation menu' : collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          size="sm"
          onClick={() => (mobileNavOpen ? setMobileNavOpen(false) : toggleCollapsed())}
        />
      </div>

      {session?.user && (
        collapsed ? (
          <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0 2px' }}>
            <IconButton icon="search" label={`Search docs (${SEARCH_KBD})`} size="sm" onClick={() => setSearchOpen(true)} />
          </div>
        ) : (
          <button type="button" className="fl-sidebar__search" onClick={() => setSearchOpen(true)}>
            <Icon name="search" size={14} />
            <span>Search docs…</span>
            <span className="fl-kbd">{SEARCH_KBD}</span>
          </button>
        )
      )}

      <div className="fl-sidebar__scroll">
        <nav className="fl-sidebar__nav" aria-label="Primary">
          {navItems.filter(i => i.group === 'main').map(item => {
            const active = location.pathname === item.to
            return (
              <Link
                key={item.id}
                to={item.to}
                aria-current={active ? 'page' : undefined}
                className={cx('fl-sidebar__link', active && 'is-active')}
                title={item.label}
              >
                <Icon name={item.icon} size={16} />
                {!collapsed && <span>{item.label}</span>}
              </Link>
            )
          })}
        </nav>

        {!collapsed && session?.user && (
          <div>
            <div className="fl-sidebar__group-title">
              <span>Knowledge Spaces</span>
            </div>
            {loadingSpaces && (
              <div className="fl-tree__empty" role="status">
                <span className="fl-spinner" aria-hidden="true" /> Loading spaces…
              </div>
            )}
            {workspaceError && (
              <div className="fl-tree__empty" role="alert">
                Couldn’t load spaces
                <ActionButton onClick={refreshSpaces}>Retry</ActionButton>
              </div>
            )}
            <div
              ref={treeRef}
              role="tree"
              aria-label="Knowledge Spaces"
              onKeyDown={onTreeKeyDown}
              style={{ display: 'flex', flexDirection: 'column', gap: 4 }}
            >
              {spaces.map(sp => {
                const open = isSpaceOpen(sp.id, sp.kind)
                const nodes = treesBySpace[sp.id] ?? []
                const active = location.pathname === `/spaces/${sp.id}`
                return (
                  <div key={sp.id} role="treeitem" aria-expanded={open} aria-selected={active}>
                    <div
                      className={cx('fl-tree__row', active && 'is-active')}
                      style={{ paddingLeft: 6 }}
                      {...importing.bind(sp)}
                    >
                      <button
                        type="button"
                        className="fl-tree__caret"
                        aria-label={open ? `Collapse ${sp.name}` : `Expand ${sp.name}`}
                        onClick={e => {
                          e.stopPropagation()
                          toggleSpace(sp.id, open)
                        }}
                      >
                        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                      </button>
                      <Icon name={sp.kind === 'personal' ? 'folder' : 'book'} size={15} />
                      <TreeLink
                        to={`/spaces/${sp.id}`}
                        aria-current={active ? 'page' : undefined}
                        title={`${sp.name} · Double-click to ${open ? 'collapse' : 'expand'}`}
                        style={{ fontWeight: 560 }}
                        onNavigate={() => setMobileNavOpen(false)}
                        onToggle={() => toggleSpace(sp.id, open)}
                      >
                        {sp.name}
                      </TreeLink>
                      {sp.canCreateDoc && (
                        <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                          <IconButton icon="plus" label={`New doc in ${sp.name}`} size="sm" actionKey={newPageKey(sp.id)} onClick={() => handleCreateInSpace(sp.id)} />
                        </div>
                      )}
                    </div>
                    {open && treeErrors[sp.id] && (
                      <div className="fl-tree__empty" role="alert">
                        Couldn’t load pages
                        <ActionButton onClick={() => loadTree(sp.id)}>Retry</ActionButton>
                      </div>
                    )}
                    {open && !treeErrors[sp.id] && treesBySpace[sp.id] === undefined && (
                      <div className="fl-tree__empty" role="status">
                        <span className="fl-spinner" aria-hidden="true" /> Loading pages…
                      </div>
                    )}
                    {open && !treeErrors[sp.id] && treesBySpace[sp.id] !== undefined && nodes.length === 0 && (
                      <div className="fl-tree__empty" role="none">
                        {sp.canCreateDoc ? (
                          <ActionButton
                            leading={<Icon name="plus" size={15} />}
                            actionKey={newPageKey(sp.id)}
                            onClick={() => handleCreateInSpace(sp.id)}
                          >
                            New page
                          </ActionButton>
                        ) : <span>No pages yet</span>}
                      </div>
                    )}
                    {open && nodes.length > 0 && (
                      <div style={{ marginLeft: 8 }}>
                        <DocTreeBranch
                          nodes={nodes}
                          depth={1}
                          activeDocId={activeDocId}
                          expanded={expandedDocs}
                          onToggle={id => setExpandedDocs(prev => {
                            const next = new Set(prev)
                            if (next.has(id)) next.delete(id)
                            else next.add(id)
                            return next
                          })}
                          bindImport={node => importing.bind(sp, node)}
                          onCreateChild={node => handleCreateInSpace(node.spaceId, node.id)}
                          onContextMenu={(e, node) =>
                            setMenuState({ anchor: { x: e.clientX, y: e.clientY, element: e.currentTarget }, node })
                          }
                          onNavigate={() => setMobileNavOpen(false)}
                        />
                      </div>
                    )}
                  </div>
                )
              })}
            </div>
          </div>
        )}

        <div>
          {!collapsed && <div className="fl-sidebar__group-title"><span>Workspace</span></div>}
          <nav className="fl-sidebar__nav" aria-label="Workspace administration">
            {navItems.filter(i => i.group === 'admin').map(item => {
              const active = location.pathname === item.to
              return (
                <Link
                  key={item.id}
                  to={item.to}
                  aria-current={active ? 'page' : undefined}
                  className={cx('fl-sidebar__link', active && 'is-active')}
                  title={item.label}
                >
                  <Icon name={item.icon} size={16} />
                  {!collapsed && <span>{item.label}</span>}
                </Link>
              )
            })}
          </nav>
        </div>
      </div>

      <div className="fl-sidebar__foot" style={collapsed ? { flexDirection: 'column', gap: 6 } : undefined}>
        {session?.user ? (
          <>
            <Avatar name={session.user.name} src={session.user.avatar} size={28} />
            {!collapsed && (
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="fl-truncate" style={{ fontSize: '0.84rem', fontWeight: 600 }}>{session.user.name}</div>
                <div className="fl-truncate fl-faint" style={{ fontSize: '0.73rem' }}>@{session.user.username}</div>
              </div>
            )}
            <IconButton
              icon="logout"
              label="Sign out"
              size="sm"
              actionKey="sign-out"
              onClick={signOut}
            />
          </>
        ) : (
          <Link to="/login" className="fl-btn fl-btn--primary fl-btn--sm fl-btn--block" style={{ textDecoration: 'none' }}>
            {collapsed ? 'In' : 'Sign in'}
          </Link>
        )}
      </div>
    </aside>
  )

  const topbarInner = (
    <>
      <div className="fl-topbar__left">
        <IconButton
          icon="menu"
          label="Open navigation menu"
          size="sm"
          className="fl-mobile-menu-btn"
          aria-expanded={mobileNavOpen}
          onClick={() => setMobileNavOpen(v => !v)}
        />
        {topbarLeft}
      </div>
      <div className="fl-topbar__right">
        {topbarRight}
        {extraTopbarActions.map(item => (
          <ErrorBoundary key={item.id} label={`plugin-topbar:${item.id}`} fallback={() => null}>
            <div>{item.render()}</div>
          </ErrorBoundary>
        ))}
        {showAskFloatingButton && (
          <Button
            ref={el => askHost.setLauncherElement(el)}
            size="sm"
            variant={askHost.floatingOpen ? 'primary' : 'ghost'}
            icon="sparkles"
            aria-label="Ask AI"
            aria-expanded={askHost.floatingOpen}
            onClick={() => askHost.toggleFloating()}
          >
            <span className="fl-hide-mobile">Ask AI</span>
          </Button>
        )}
        <ThemeToggle persist={Boolean(session?.user)} />
        {session?.user && (
          <div style={{ position: 'relative' }}>
            <IconButton
              icon="bell"
              label={notifications.unreadCount > 0 ? `Notifications (${notifications.unreadCount} unread)` : 'Notifications'}
              size="sm"
              onClick={() => {
                setNotifOpen(true)
                void refreshNotifications()
              }}
            />
            {notifications.unreadCount > 0 && (
              <span
                aria-hidden="true"
                style={{
                  position: 'absolute',
                  top: 2,
                  right: 2,
                  width: 7,
                  height: 7,
                  borderRadius: '50%',
                  background: 'var(--fl-danger)',
                }}
              />
            )}
          </div>
        )}
      </div>
    </>
  )

  const frame = (
    <div className="fl-shell" onDragOver={preventFileNavigation} onDrop={preventFileNavigation}>
      {importing.ui}
      {importing.busy && <div className="fl-file-hint" role="status"><span className="fl-spinner" /> Importing pages…</div>}
      <a href="#main" className="fl-skip-link">Skip to content</a>
      <ImpersonationBanner />
      <div className="fl-shell__body">
        {mobileNavOpen && (
          <div
            className="fl-mobile-backdrop"
            aria-hidden="true"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        {renderHook('shell.sidebar', { collapsed }, () => defaultSidebar)}

        {!collapsed && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label="Resize sidebar"
            aria-valuenow={sidebarWidth}
            aria-valuemin={200}
            aria-valuemax={420}
            className={cx('fl-resize-handle', dragging && 'is-dragging')}
            onPointerDown={onResizePointerDown}
            onPointerMove={onResizePointerMove}
            onPointerUp={onResizePointerUp}
            onPointerCancel={onResizePointerUp}
            onKeyDown={onResizeKeyDown}
            onDoubleClick={() => setSidebarWidth(264)}
          />
        )}

        <main id="main" tabIndex={-1} className="fl-main">
          {renderHook('shell.topbar', { children: topbarInner }, props => (
            <header className="fl-topbar">{props.children}</header>
          ))}
          {children}
        </main>
      </div>

      <FloatingMenu
        anchor={menuState?.anchor ?? null}
        entries={docMenuEntries}
        onClose={() => setMenuState(null)}
      />

      {renderHook('search.dialog', { open: searchOpen, onClose: () => setSearchOpen(false) }, props => (
        <GlobalSearchDialog {...props} />
      ))}

      <Modal open={notifOpen} onClose={() => setNotifOpen(false)} title="Notifications" variant="drawer" narrowDrawer>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Badge tone={notifications.unreadCount > 0 ? 'accent' : 'neutral'}>
            {notifications.unreadCount} unread
          </Badge>
          {notifications.unreadCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              actionKey="read-all"
              onClick={async () => {
                try {
                  await api(`${NOTIFICATIONS_PATH}/read-all`, { method: 'POST' })
                  await refreshNotifications()
                } catch (err) {
                  notify.error(err instanceof Error ? err.message : 'Failed to mark notifications read.')
                }
              }}
            >
              Mark all read
            </Button>
          )}
        </div>
        {notifications.notifications.length === 0 ? (
          <EmptyState
            icon="bell"
            title="You're all caught up"
            description="Mentions, comments, and document shares will appear here."
          />
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {notifications.notifications.map(n => (
              <ActionButton
                actionKey={`read:${n.id}`}
                key={n.id}
                type="button"
                className="fl-card"
                style={{
                  padding: 12,
                  width: '100%',
                  textAlign: 'left',
                  font: 'inherit',
                  color: 'inherit',
                  cursor: n.documentId ? 'pointer' : 'default',
                  borderColor: n.readAt ? 'var(--fl-border)' : 'var(--fl-accent)',
                }}
                onClick={async () => {
                  if (!n.readAt) {
                    try {
                      await api(`${NOTIFICATIONS_PATH}/${n.id}/read`, { method: 'POST' })
                      await refreshNotifications()
                    } catch (error) {
                      if (isAbortError(error)) return
                      notify.error('Could not mark this notification as read.')
                    }
                  }
                  if (n.documentId) {
                    setNotifOpen(false)
                    navigate(`/docs/${n.documentId}`)
                  }
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.78rem' }}>
                  <Badge tone="accent">{n.kind}</Badge>
                  <span className="fl-faint">{formatRelativeTime(n.createdAt)}</span>
                </div>
                <p style={{ marginTop: 6, fontSize: '0.86rem' }}>{n.message}</p>
              </ActionButton>
            ))}
          </div>
        )}
      </Modal>

      <Modal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title="Keyboard Shortcuts">
        <div className="fl-stack" style={{ gap: 8 }}>
          {[
            [SEARCH_KBD, 'Open global hybrid & semantic search'],
            [ASK_KBD, 'Toggle floating Ask AI assistant'],
            [FIND_KBD, 'Find & replace in active document'],
            ['/', 'Open Markdown slash command menu'],
            ['/ai', 'Open Inline AI Writing Copilot'],
            ['?', 'Toggle this shortcuts reference'],
          ].map(([keys, desc]) => (
            <div key={keys} className="fl-between" style={{ padding: '4px 0', borderBottom: '1px solid var(--fl-border)' }}>
              <span className="fl-small">{desc}</span>
              <kbd className="fl-kbd">{keys}</kbd>
            </div>
          ))}
        </div>
      </Modal>

      {pluginOverlays.map(item => (
        <ErrorBoundary key={item.id} label={`plugin-overlay:${item.id}`} fallback={() => null}>
          <div>{item.render()}</div>
        </ErrorBoundary>
      ))}
    </div>
  )

  return renderHook('shell.layout', { children: frame }, () => frame)
}
