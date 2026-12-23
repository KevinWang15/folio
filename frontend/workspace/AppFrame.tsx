import { useCallback, useRef, useState, type MouseEvent, type ReactNode } from 'react'
import { Link, useLocation, useNavigate } from 'react-router'
import { toast } from 'sonner'
import { docPath, type DocumentTreeNode } from '#shared/documents.ts'
import { NOTIFICATIONS_PATH } from '#shared/notifications.ts'
import { api } from '../api.ts'
import { FOLIO_ASSISTANT_ID, toggleAssistant, useAssistantOpen } from '../assistant/owner.ts'
import { ACCENTS, getStoredAccent, getStoredTheme, switchAccent, switchTheme, type AccentName, type ThemeMode } from '../lib/theme.ts'
import { cx, formatRelativeTime } from '../lib/utils.ts'
import { renderHook, useHookValue } from '../plugins/registry.ts'
import type { RenderItem, SidebarNavItem } from '../plugins/types.ts'
import { GlobalSearchDialog } from '../search/GlobalSearchDialog.tsx'
import { ImpersonationBanner } from '../session/ImpersonationBanner.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { Avatar, Badge, Button, FloatingMenu, FolioMark, Icon, IconButton, Modal, type MenuEntry } from '../ui/index.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'

function DocTreeBranch({
  nodes,
  depth,
  activeDocId,
  expanded,
  onToggle,
  onCreateChild,
  onContextMenu,
}: {
  nodes: readonly DocumentTreeNode[]
  depth: number
  activeDocId?: string
  expanded: Set<string>
  onToggle: (id: string) => void
  onCreateChild: (node: DocumentTreeNode) => void
  onContextMenu: (e: MouseEvent, node: DocumentTreeNode) => void
}) {
  const navigate = useNavigate()
  return (
    <div className="fl-tree">
      {nodes.map(node => {
        const hasChildren = node.children.length > 0
        const isOpen = expanded.has(node.id)
        const active = activeDocId === node.id
        return (
          <div key={node.id}>
            <div
              className={cx('fl-tree__row', active && 'is-active')}
              style={{ paddingLeft: 6 + depth * 14 }}
              onClick={() => navigate(`/docs/${node.id}`)}
              onContextMenu={e => {
                e.preventDefault()
                onContextMenu(e, node)
              }}
            >
              <button
                type="button"
                className="fl-tree__caret"
                aria-label={isOpen ? 'Collapse' : 'Expand'}
                onClick={e => {
                  e.stopPropagation()
                  if (hasChildren) onToggle(node.id)
                }}
              >
                {hasChildren && <Icon name={isOpen ? 'chevronDown' : 'chevronRight'} size={12} />}
              </button>
              <Icon name={node.docType === 'folder' ? 'folder' : 'file'} size={14} />
              <span className="fl-tree__label">{node.title}</span>
              <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                <IconButton
                  icon="plus"
                  label="New subpage"
                  size="sm"
                  onClick={() => onCreateChild(node)}
                />
                <IconButton
                  icon="more"
                  label="Document actions"
                  size="sm"
                  onClick={e => onContextMenu(e, node)}
                />
              </div>
            </div>
            {hasChildren && isOpen && (
              <DocTreeBranch
                nodes={node.children}
                depth={depth + 1}
                activeDocId={activeDocId}
                expanded={expanded}
                onToggle={onToggle}
                onCreateChild={onCreateChild}
                onContextMenu={onContextMenu}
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
  const { session, signOut, canGlobal } = useSession()
  const {
    spaces,
    treesBySpace,
    notifications,
    searchOpen,
    setSearchOpen,
    loadTree,
    createDoc,
    refreshNotifications,
  } = useWorkspace()
  const askOpen = useAssistantOpen(FOLIO_ASSISTANT_ID)
  const location = useLocation()
  const navigate = useNavigate()

  const [collapsed, setCollapsed] = useState(() => localStorage.getItem('folio.sidebar') === '1')
  const [sidebarWidth, setSidebarWidth] = useState(264)
  const [expandedSpaces, setExpandedSpaces] = useState<Set<string>>(() => new Set())
  const [expandedDocs, setExpandedDocs] = useState<Set<string>>(() => new Set())
  const [menuState, setMenuState] = useState<{ anchor: { x: number; y: number }; node: DocumentTreeNode } | null>(null)
  const [notifOpen, setNotifOpen] = useState(false)
  const [appearanceOpen, setAppearanceOpen] = useState(false)
  const [theme, setTheme] = useState<ThemeMode>(getStoredTheme)
  const [accent, setAccent] = useState<AccentName>(getStoredAccent)
  const dragRef = useRef(false)

  const toggleCollapsed = () => {
    setCollapsed(prev => {
      const next = !prev
      try { localStorage.setItem('folio.sidebar', next ? '1' : '0') } catch { /* ignore */ }
      return next
    })
  }

  const startResize = (e: MouseEvent) => {
    e.preventDefault()
    dragRef.current = true
    const onMove = (ev: globalThis.MouseEvent) => {
      if (!dragRef.current) return
      setSidebarWidth(Math.max(210, Math.min(420, ev.clientX)))
    }
    const onUp = () => {
      dragRef.current = false
      window.removeEventListener('mousemove', onMove)
      window.removeEventListener('mouseup', onUp)
    }
    window.addEventListener('mousemove', onMove)
    window.addEventListener('mouseup', onUp)
  }

  const toggleSpace = useCallback((spaceId: string) => {
    setExpandedSpaces(prev => {
      const next = new Set(prev)
      if (next.has(spaceId)) next.delete(spaceId)
      else {
        next.add(spaceId)
        void loadTree(spaceId).catch(() => undefined)
      }
      return next
    })
  }, [loadTree])

  const handleCreateInSpace = async (spaceId: string, parentId: string | null = null) => {
    try {
      const doc = await createDoc({ spaceId, parentId, title: 'Untitled' })
      if (parentId) setExpandedDocs(prev => new Set(prev).add(parentId))
      setExpandedSpaces(prev => new Set(prev).add(spaceId))
      navigate(`/docs/${doc.id}`)
      toast.success('Created new document')
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Could not create document')
    }
  }

  const docMenuEntries: MenuEntry[] = menuState
    ? [
        {
          kind: 'item',
          id: 'subpage',
          label: 'Add subpage',
          icon: 'plus',
          onSelect: () => void handleCreateInSpace(menuState.node.spaceId, menuState.node.id),
        },
        {
          kind: 'item',
          id: 'duplicate',
          label: 'Duplicate',
          icon: 'copy',
          onSelect: async () => {
            try {
              const copy = await api<{ id: string }>(`${docPath(menuState.node.id)}/duplicate`, { method: 'POST' })
              await loadTree(menuState.node.spaceId)
              navigate(`/docs/${copy.id}`)
              toast.success('Document duplicated')
            } catch (err) {
              toast.error(err instanceof Error ? err.message : 'Failed to duplicate')
            }
          },
        },
        {
          kind: 'item',
          id: 'export-md',
          label: 'Export Markdown (.md)',
          icon: 'download',
          onSelect: () => {
            window.open(`${docPath(menuState.node.id)}/export?format=md`, '_blank')
          },
        },
        { kind: 'sep', id: 'sep1' },
        {
          kind: 'item',
          id: 'trash',
          label: 'Move to Trash',
          icon: 'trash',
          danger: true,
          onSelect: async () => {
            try {
              await api(docPath(menuState.node.id), { method: 'DELETE' })
              await loadTree(menuState.node.spaceId)
              toast.success('Moved to Trash')
              if (activeDocId === menuState.node.id) navigate('/')
            } catch (err) {
              toast.error(err instanceof Error ? err.message : 'Failed to delete')
            }
          },
        },
      ]
    : []

  const defaultNavItems: SidebarNavItem[] = [
    { id: 'home', to: '/', label: 'Home & Drive', group: 'main', icon: 'home' },
    { id: 'ask', to: '/ask', label: 'Ask AI', group: 'main', icon: 'sparkles' },
    { id: 'plugins', to: '/plugins', label: 'Plugins', group: 'admin', icon: 'puzzle' },
    { id: 'settings', to: '/settings', label: 'Settings', group: 'admin', icon: 'settings' },
    ...(canGlobal('user.read') || canGlobal('role.read')
      ? [
          { id: 'access', to: '/admin/access', label: 'Access & RBAC', group: 'admin' as const, icon: 'shield' as const },
          { id: 'org', to: '/admin/org', label: 'Organizations', group: 'admin' as const, icon: 'org' as const },
          { id: 'groups', to: '/admin/groups', label: 'Groups', group: 'admin' as const, icon: 'users' as const },
        ]
      : []),
  ]
  const navItems = useHookValue('shell.sidebarItems', defaultNavItems, items => items)
  const extraTopbarActions = useHookValue('shell.topbarActions', [] as RenderItem[], items => items)
  const pluginOverlays = useHookValue('shell.overlays', [] as RenderItem[], items => items)

  const frame = (
    <div className="fl-shell">
      <ImpersonationBanner />
      <div className="fl-shell__body">
        <aside
          className={cx('fl-sidebar', collapsed && 'fl-sidebar--collapsed')}
          style={!collapsed ? { width: sidebarWidth } : undefined}
        >
          <div className="fl-sidebar__head">
            <Link to="/" className="fl-sidebar__brand">
              <FolioMark size={24} />
              {!collapsed && <span>Folio</span>}
            </Link>
            <IconButton icon="sidebar" label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'} size="sm" onClick={toggleCollapsed} />
          </div>

          {!collapsed && (
            <button type="button" className="fl-sidebar__search" onClick={() => setSearchOpen(true)}>
              <Icon name="search" size={14} />
              <span>Search docs…</span>
              <span className="fl-kbd">⌘K</span>
            </button>
          )}

          <div className="fl-sidebar__scroll">
            <nav className="fl-sidebar__nav">
              {navItems.filter(i => i.group === 'main').map(item => (
                <Link
                  key={item.id}
                  to={item.to}
                  className={cx('fl-sidebar__link', location.pathname === item.to && 'is-active')}
                  title={item.label}
                >
                  <Icon name={item.icon} size={16} />
                  {!collapsed && <span>{item.label}</span>}
                </Link>
              ))}
            </nav>

            {!collapsed && (
              <div>
                <div className="fl-sidebar__group-title">
                  <span>Knowledge Spaces</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                  {spaces.map(sp => {
                    const open = expandedSpaces.has(sp.id) || (treesBySpace[sp.id]?.length ?? 0) > 0 && sp.kind === 'wiki' && expandedSpaces.size === 0
                    const nodes = treesBySpace[sp.id] ?? []
                    return (
                      <div key={sp.id}>
                        <div
                          className={cx('fl-tree__row', location.pathname === `/spaces/${sp.id}` && 'is-active')}
                          style={{ paddingLeft: 6 }}
                          onClick={() => navigate(`/spaces/${sp.id}`)}
                        >
                          <button
                            type="button"
                            className="fl-tree__caret"
                            aria-label="Toggle space"
                            onClick={e => {
                              e.stopPropagation()
                              toggleSpace(sp.id)
                            }}
                          >
                            <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                          </button>
                          <Icon name={sp.kind === 'personal' ? 'folder' : 'book'} size={15} />
                          <span className="fl-tree__label" style={{ fontWeight: 560 }}>{sp.name}</span>
                          {sp.canCreateDoc && (
                            <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                              <IconButton icon="plus" label={`New doc in ${sp.name}`} size="sm" onClick={() => void handleCreateInSpace(sp.id)} />
                            </div>
                          )}
                        </div>
                        {open && (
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
                              onCreateChild={node => void handleCreateInSpace(node.spaceId, node.id)}
                              onContextMenu={(e, node) => setMenuState({ anchor: { x: e.clientX, y: e.clientY }, node })}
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
              <nav className="fl-sidebar__nav">
                {navItems.filter(i => i.group === 'admin').map(item => (
                  <Link
                    key={item.id}
                    to={item.to}
                    className={cx('fl-sidebar__link', location.pathname === item.to && 'is-active')}
                    title={item.label}
                  >
                    <Icon name={item.icon} size={16} />
                    {!collapsed && <span>{item.label}</span>}
                  </Link>
                ))}
              </nav>
            </div>
          </div>

          <div className="fl-sidebar__foot">
            {session?.user ? (
              <>
                <Avatar name={session.user.name} src={session.user.avatar} size={28} />
                {!collapsed && (
                  <div style={{ minWidth: 0, flex: 1 }}>
                    <div className="fl-truncate" style={{ fontSize: '0.84rem', fontWeight: 600 }}>{session.user.name}</div>
                    <div className="fl-truncate fl-faint" style={{ fontSize: '0.73rem' }}>@{session.user.username}</div>
                  </div>
                )}
                {!collapsed && (
                  <IconButton
                    icon="logout"
                    label="Sign out"
                    size="sm"
                    onClick={async () => {
                      await signOut()
                      navigate('/login')
                    }}
                  />
                )}
              </>
            ) : (
              <Link to="/login" className="fl-btn fl-btn--primary fl-btn--sm fl-btn--block" style={{ textDecoration: 'none' }}>
                {collapsed ? 'In' : 'Sign in'}
              </Link>
            )}
          </div>
        </aside>

        {!collapsed && <div className="fl-resize-handle" onMouseDown={startResize} />}

        <main className="fl-main">
          <header className="fl-topbar">
            <div className="fl-topbar__left">{topbarLeft}</div>
            <div className="fl-topbar__right">
              {topbarRight}
              {extraTopbarActions.map(item => <div key={item.id}>{item.render()}</div>)}
              <Button
                size="sm"
                variant={askOpen ? 'primary' : 'ghost'}
                icon="sparkles"
                aria-expanded={askOpen}
                onClick={() => toggleAssistant(FOLIO_ASSISTANT_ID)}
              >
                Ask AI
              </Button>
              <IconButton icon="sun" label="Appearance" size="sm" onClick={() => setAppearanceOpen(true)} />
              {session?.user && (
                <div style={{ position: 'relative' }}>
                  <IconButton icon="bell" label="Notifications" size="sm" onClick={() => setNotifOpen(true)} />
                  {notifications.unreadCount > 0 && (
                    <span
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
          </header>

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

      <Modal open={notifOpen} onClose={() => setNotifOpen(false)} title="Notifications" variant="drawer">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <Badge tone={notifications.unreadCount > 0 ? 'accent' : 'neutral'}>
            {notifications.unreadCount} unread
          </Badge>
          {notifications.unreadCount > 0 && (
            <Button
              size="sm"
              variant="ghost"
              onClick={async () => {
                await api(`${NOTIFICATIONS_PATH}/read-all`, { method: 'POST' })
                await refreshNotifications()
              }}
            >
              Mark all read
            </Button>
          )}
        </div>
        {notifications.notifications.length === 0 ? (
          <p className="fl-muted fl-small">You are all caught up.</p>
        ) : (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            {notifications.notifications.map(n => (
              <div
                key={n.id}
                className="fl-card"
                style={{
                  padding: 12,
                  cursor: n.documentId ? 'pointer' : 'default',
                  borderColor: n.readAt ? 'var(--fl-border)' : 'var(--fl-accent)',
                }}
                onClick={async () => {
                  if (!n.readAt) {
                    await api(`${NOTIFICATIONS_PATH}/${n.id}/read`, { method: 'POST' }).catch(() => undefined)
                    await refreshNotifications()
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
              </div>
            ))}
          </div>
        )}
      </Modal>

      <Modal open={appearanceOpen} onClose={() => setAppearanceOpen(false)} title="Appearance & Theme">
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <div>
            <div className="fl-field__label" style={{ marginBottom: 8 }}>Color Theme</div>
            <div style={{ display: 'flex', gap: 8 }}>
              {(['system', 'light', 'dark'] as const).map(mode => (
                <Button
                  key={mode}
                  variant={theme === mode ? 'primary' : 'default'}
                  onClick={e => {
                    setTheme(mode)
                    switchTheme(mode, { x: e.clientX, y: e.clientY })
                  }}
                >
                  {mode[0]!.toUpperCase() + mode.slice(1)}
                </Button>
              ))}
            </div>
          </div>
          <div>
            <div className="fl-field__label" style={{ marginBottom: 8 }}>Accent Palette (OKLCH Tinted Neutrals)</div>
            <div className="fl-swatches">
              {ACCENTS.map(item => (
                <button
                  key={item.id}
                  type="button"
                  className="fl-swatch"
                  title={item.label}
                  aria-label={item.label}
                  aria-pressed={accent === item.id}
                  style={{ background: item.color }}
                  onClick={() => {
                    setAccent(item.id)
                    switchAccent(item.id)
                  }}
                />
              ))}
            </div>
          </div>
        </div>
      </Modal>

      {pluginOverlays.map(item => <div key={item.id}>{item.render()}</div>)}
    </div>
  )

  return renderHook('shell.layout', { children: frame }, () => frame)
}
