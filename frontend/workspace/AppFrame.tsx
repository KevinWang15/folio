import { msg } from '../i18n/messages.ts'
import { Fragment, useCallback, useContext, useEffect, useMemo, useRef, useState, type CSSProperties, type HTMLAttributes, type KeyboardEvent, type MouseEvent, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Link, matchPath, useLinkClickHandler, useLocation, useNavigate, type LinkProps } from 'react-router'
import type { DocumentTreeNode } from '#shared/documents.ts'
import { docPage, spacePage } from '#shared/pages.ts'
import type { SpaceSummary } from '#shared/spaces.ts'
import { preventFileNavigation } from '../components/useFileDrop.tsx'
import { useAskHost } from '../assistant/askHostContext.ts'
import { desktopApp } from '../desktopApp.ts'
import { cx, prefersReducedMotion } from '../lib/utils.ts'
import { mayUseAi } from '#shared/session.ts'
import { NotificationBell } from '../notifications/NotificationBell.tsx'
import { renderHook, useListHook, usePluginRegistryVersion } from '../plugins/registry.ts'
import type { SidebarNavItem } from '../plugins/types.ts'
import { GlobalSearchDialog } from '../search/GlobalSearchDialog.tsx'
import { ImpersonationBanner } from '../session/ImpersonationBanner.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { ActionButton, Avatar, FloatingMenu, FolioMark, Icon, IconButton, Modal } from '../ui/index.ts'
import { usePendingAction } from '../ui/usePendingAction.ts'
import { drivePaths, driveViews } from './driveViews.ts'
import { documentPath, newPageKey } from './documentActions.ts'
import { useCreatePage } from './documentCommands.ts'
import { DocumentMenuButton, DocumentMenuProvider } from './DocumentMenu.tsx'
import { useDocumentContextMenu } from './documentMenuContext.ts'
import { NewSpaceDialog } from './NewSpaceDialog.tsx'
import { ThemeToggle } from './ThemeToggle.tsx'
import { usePageImport } from './usePageImport.ts'
import { sidebarPinKey } from './useSidebarPins.ts'
import { opensByDefault, SIDEBAR_WIDTH } from './sidebarSpaces.ts'
import { FrameContext, type FrameApi } from './frameContext.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'
import { useAdminSections } from '../pages/admin/sections.ts'

const IS_APPLE = /Mac|iPhone|iPad|iPod/i.test(navigator.platform || navigator.userAgent)
const SEARCH_KBD = IS_APPLE ? '⌘K' : 'Ctrl K'
const ASK_KBD = IS_APPLE ? '⌘⇧A' : 'Ctrl+Shift+A'
const FIND_KBD = IS_APPLE ? '⌘F' : 'Ctrl+F'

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
  bindImport,
  onNavigate,
}: {
  nodes: readonly DocumentTreeNode[]
  depth: number
  activeDocId?: string
  expanded: Set<string>
  onToggle: (id: string) => void
  bindImport: (node: DocumentTreeNode) => HTMLAttributes<HTMLDivElement>
  onNavigate?: () => void
}) {
  const onContextMenu = useDocumentContextMenu('right-start')
  const { create } = useCreatePage()
  return (
    <div className="fl-tree" role="group">
      {nodes.map(node => {
        const hasChildren = node.children.length > 0
        const isOpen = expanded.has(node.id)
        const active = activeDocId === node.id
        return (
          <div key={node.id} role="treeitem" aria-expanded={hasChildren ? isOpen : undefined} aria-selected={active}>
            <div
              className={cx('fl-tree__row fl-tree__row--doc', active && 'is-active')}
              style={{ '--depth': depth } as CSSProperties}
              {...bindImport(node)}
              onContextMenu={e => onContextMenu(e, node)}
            >
              <button
                type="button"
                className="fl-tree__caret"
                aria-label={hasChildren ? (isOpen ? msg('Collapse {title}', { title: node.title }) : msg('Expand {title}', { title: node.title })) : undefined}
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
                to={docPage(node.id)}
                aria-current={active ? 'page' : undefined}
                title={hasChildren ? treeHint(node.title, isOpen) : node.title}
                onNavigate={onNavigate}
                onToggle={hasChildren ? () => onToggle(node.id) : undefined}
              >
                {node.title}
              </TreeLink>
              <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                {node.capabilities.canCreateChild && (
                  <IconButton icon="plus" label={msg('New subpage')} showSharedBusy size="sm"
                    actionKey={newPageKey(node.spaceId, node.id)}
                    onClick={() => create({ spaceId: node.spaceId, parentId: node.id })} />
                )}
                <DocumentMenuButton doc={node} placement="right-start" />
              </div>
            </div>
            {hasChildren && isOpen && (
              <DocTreeBranch
                nodes={node.children}
                depth={depth + 1}
                activeDocId={activeDocId}
                expanded={expanded}
                onToggle={onToggle}
                bindImport={bindImport}
                onNavigate={onNavigate}
              />
            )}
          </div>
        )
      })}
    </div>
  )
}


/**
 * A page's top bar: its title on the left and its actions on the right, drawn through `shell.topbar`. In
 * Folio's frame the bar also holds the app's actions (Ask AI, theme, notifications) and, on small screens,
 * the menu button; in a page view it holds only the page's own.
 */
export function Topbar({ title, actions }: { title?: ReactNode; actions?: ReactNode }) {
  const frame = useContext(FrameContext)
  const shell = frame?.kind === 'shell' ? frame : null
  const { session } = useSession()
  const askHost = useAskHost()
  const location = useLocation()
  usePluginRegistryVersion()
  const extraTopbarActions = useListHook('shell.topbarActions', shell ? { items: [], pathname: location.pathname } : null)
  const showAskFloatingButton = Boolean(shell && mayUseAi(session) && location.pathname !== '/ask')

  const contents = (
    <>
      <div className="fl-topbar__left">
        {shell && (
          <IconButton
            icon="menu"
            label={msg('Open navigation menu')}
            size="sm"
            className="fl-mobile-menu-btn"
            aria-expanded={shell.mobileNavOpen}
            onClick={shell.toggleMobileNav}
          />
        )}
        {title}
      </div>
      <div className="fl-topbar__right">
        {actions}
        {extraTopbarActions.map(item => <Fragment key={item.id}>{item.render()}</Fragment>)}
        {showAskFloatingButton && (
          <IconButton
            size="sm"
            variant={askHost.floatingOpen ? 'primary' : 'ghost'}
            icon="sparkles"
            label={msg('Ask AI')}
            className="fl-drawer-only"
            aria-expanded={askHost.floatingOpen}
            onClick={event => {
              askHost.setLauncherElement(event.currentTarget)
              askHost.toggleFloating()
            }}
          />
        )}
        {shell && <ThemeToggle />}
        {shell && <NotificationBell />}
      </div>
    </>
  )

  return renderHook('shell.topbar', { children: contents, title, actions }, props => (
    <header className="fl-topbar">{props.children}</header>
  ))
}

/**
 * Folio's frame around its pages: the sidebar and the page area, which `shell.layout` can replace, with the
 * app's dialogs and the impersonation banner, which it can't. It stays mounted while people move between the
 * pages inside it.
 */
export function AppFrame({ children }: { children: ReactNode }) {
  const { session, loading: sessionLoading, signOut, canGlobal, canAnyOrg, settings, updateSettings } = useSession()
  const {
    pins, setPinned,
    spaces,
    loadingSpaces,
    pinsSettled,
    workspaceError,
    refreshSpaces,
    treesBySpace,
    treeErrors,
    searchOpen,
    setSearchOpen,
    sidebarWidth,
    setSidebarWidth,
    spaceOpenOverrides,
    setSpaceOpenOverrides,
    expandedDocs,
    setExpandedDocs,
    loadTree,
  } = useWorkspace()
  const askHost = useAskHost()
  const importing = usePageImport()
  const location = useLocation()
  // The sidebar marks the page whose address is open.
  const activeDocId = matchPath('/docs/:id', location.pathname)?.params.id
  // Pinned pages sit above the spaces, so both sections show once both have loaded: nothing jumps.
  const sidebarSettled = !loadingSpaces && pinsSettled

  const desktopCollapsed = settings.sidebarCollapsed
  const [mobileNavOpenPath, setMobileNavOpenPath] = useState<string | null>(null)
  const mobileNavOpen = mobileNavOpenPath === location.pathname
  const collapsed = desktopCollapsed && !mobileNavOpen
  const setMobileNavOpen = (next: boolean | ((prev: boolean) => boolean)) => {
    setMobileNavOpenPath(prev => {
      const isOpen = prev === location.pathname
      const target = typeof next === 'function' ? next(isOpen) : next
      return target ? location.pathname : null
    })
  }
  const frameApi = useMemo<FrameApi>(() => ({
    kind: 'shell',
    mobileNavOpen,
    toggleMobileNav: () => setMobileNavOpenPath(prev => prev === location.pathname ? null : location.pathname),
  }), [mobileNavOpen, location.pathname])
  const [dragging, setDragging] = useState(false)
  const { create } = useCreatePage()
  const [shortcutsOpen, setShortcutsOpen] = useState(false)
  const [newSpaceOpen, setNewSpaceOpen] = useState(false)
  const [accountMenu, setAccountMenu] = useState<HTMLButtonElement | null>(null)
  // In the desktop app, a space's right-click menu opens it in a window of its own.
  const [spaceMenu, setSpaceMenu] = useState<{ x: number; y: number; id: string } | null>(null)
  const navigate = useNavigate()
  const treeRef = useRef<HTMLDivElement>(null)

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
    for (const [spaceId, nodes] of Object.entries(treesBySpace)) {
      const ancestors = documentPath(nodes, activeDocId)?.slice(0, -1).map(n => n.id)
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
  const toggleCollapsed = () => {
    const toggle = () => { void sidebarToggle.run(() => updateSettings({ sidebarCollapsed: !collapsed })) }
    if (!document.startViewTransition || !CSS.supports('selector(:active-view-transition-type(fl-sidebar))')
      || prefersReducedMotion()) {
      toggle()
      return
    }

    // Capture the two settled layouts. Only the optimistic React commit belongs
    // in the transition callback, so a slow settings write never blocks painting.
    document.startViewTransition({ types: ['fl-sidebar'], update: () => flushSync(toggle) })
  }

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
    else if (e.key === 'Home') { e.preventDefault(); setSidebarWidth(SIDEBAR_WIDTH.min) }
    else if (e.key === 'End') { e.preventDefault(); setSidebarWidth(SIDEBAR_WIDTH.max) }
    else if (e.key === 'Enter') { e.preventDefault(); toggleCollapsed() }
  }

  // Tree keyboard navigation in the spaces tree: arrow keys, Home and End, as the ARIA tree pattern describes.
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
    (space: SpaceSummary, index: number) => Object.hasOwn(spaceOpenOverrides, space.id)
      ? Boolean(spaceOpenOverrides[space.id])
      : opensByDefault(space, index),
    [spaceOpenOverrides],
  )

  const toggleSpace = useCallback((spaceId: string, currentlyOpen: boolean) => {
    const nextOpen = !currentlyOpen
    setSpaceOpenOverrides(prev => ({ ...prev, [spaceId]: nextOpen }))
    if (nextOpen) {
      void loadTree(spaceId).catch(() => undefined)
    }
  }, [loadTree, setSpaceOpenOverrides])

  const canUseAi = mayUseAi(session)
  const adminSections = useAdminSections()
  const showAskFloatingButton = Boolean(canUseAi && location.pathname !== '/ask')

  const defaultNavItems: SidebarNavItem[] = [
    ...(session?.user ? [{ id: 'home', to: '/', label: msg('Home'), group: 'main' as const, icon: 'home' as const }] : []),
    ...(session?.user ? drivePaths.map(id => ({ id, to: '/' + id, group: 'main' as const, ...driveViews[id] })) : []),
    ...(canUseAi ? [{ id: 'ask', to: '/ask', label: msg('Ask AI'), group: 'footer' as const, icon: 'sparkles' as const }] : []),
    ...(adminSections.length
      ? [{ id: 'admin', to: '/admin', label: msg('Admin'), group: 'admin' as const, icon: 'shield' as const }]
      : []),
  ]
  usePluginRegistryVersion()
  const navItems = useListHook('shell.sidebarItems', { items: defaultNavItems })
  const pluginOverlays = useListHook('shell.overlays', { items: [], pathname: location.pathname })

  const sidebarLinks = (group: SidebarNavItem['group']) =>
    navItems.filter(item => item.group === group).map(item => {
      const active = location.pathname === item.to || (item.to !== '/' && location.pathname.startsWith(item.to + '/'))
      // Ask AI opens the floating assistant over the current page. /ask stays available as a full page.
      if (item.id === 'ask' && showAskFloatingButton) return (
        <button
          key={item.id}
          type="button"
          aria-label={collapsed ? item.label : undefined}
          aria-expanded={askHost.floatingOpen}
          className={cx('fl-sidebar__link', askHost.floatingOpen && 'is-active')}
          title={msg('{label} ({ASK_KBD})', { label: item.label, ASK_KBD })}
          onClick={event => {
            askHost.setLauncherElement(event.currentTarget)
            setMobileNavOpen(false)
            askHost.toggleFloating()
          }}
        >
          <Icon name={item.icon} size={16} />
          {!collapsed && <span>{item.label}</span>}
        </button>
      )
      return (
        <Link
          key={item.id}
          to={item.to}
          aria-current={active ? 'page' : undefined}
          aria-label={collapsed ? item.label : undefined}
          className={cx('fl-sidebar__link', active && 'is-active')}
          title={item.label}
          onClick={() => setMobileNavOpen(false)}
        >
          <Icon name={item.icon} size={16} />
          {!collapsed && <span>{item.label}</span>}
        </Link>
      )
    })

  const defaultSidebar = (
    <aside
      aria-label={msg('Workspace navigation')}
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
          label={mobileNavOpen ? msg('Close navigation menu') : collapsed ? msg('Expand sidebar') : msg('Collapse sidebar')}
          size="sm"
          onClick={() => (mobileNavOpen ? setMobileNavOpen(false) : toggleCollapsed())}
        />
      </div>

      {session?.user && (
        collapsed ? (
          <div className="fl-sidebar__search-icon">
            <IconButton icon="search" label={msg('Search docs ({SEARCH_KBD})', { SEARCH_KBD })} size="sm" onClick={() => setSearchOpen(true)} />
          </div>
        ) : (
          <button type="button" className="fl-sidebar__search" onClick={() => setSearchOpen(true)}>
            <Icon name="search" size={14} />
            <span>{msg('Search docs…')}</span>
            <span className="fl-kbd">{SEARCH_KBD}</span>
          </button>
        )
      )}

      <div className="fl-sidebar__scroll">
        <nav className="fl-sidebar__nav" aria-label={msg('Primary')}>
          {sidebarLinks('main')}
        </nav>

        {!collapsed && session?.user && (
          <div>
            {sidebarSettled && !!pins?.length && <nav aria-label={msg('Pinned documents')}>
              <div className="fl-sidebar__group-title"><span>{msg('Pinned')}</span></div>
              {pins.map(pin => (
                <div key={pin.id} className={cx('fl-tree__row', activeDocId === pin.id && 'is-active')}>
                  <Icon name="pin" size={14} />
                  <Link className="fl-tree__label" to={docPage(pin.id)} title={pin.title}
                    aria-current={activeDocId === pin.id ? 'page' : undefined} onClick={() => setMobileNavOpen(false)}>
                    {pin.title}
                  </Link>
                  {canGlobal('favorite.write') && <div className="fl-tree__actions">
                    <IconButton size="sm" icon="close" actionKey={sidebarPinKey(pin.id)} label={msg('Unpin {title}', { title: pin.title })}
                      onClick={() => setPinned(pin.id, false)} />
                  </div>}
                </div>
              ))}
            </nav>}
            <div className="fl-sidebar__group-title">
              <span>{msg('Spaces')}</span>
              {canAnyOrg('space.create') && (
                <IconButton size="sm" variant="ghost" icon="plus" label={msg('New space')} onClick={() => setNewSpaceOpen(true)} />
              )}
            </div>
            {!sidebarSettled && !workspaceError && (
              <div className="fl-tree__empty" role="status">
                <span className="fl-spinner" aria-hidden="true" /> {msg('Loading spaces…')}</div>
            )}
            {workspaceError && (
              <div className="fl-tree__empty" role="alert">
                {msg('Couldn’t load spaces')} <ActionButton onClick={refreshSpaces}>{msg('Retry')}</ActionButton>
              </div>
            )}
            <div
              ref={treeRef}
              role="tree"
              aria-label={msg('Spaces')}
              onKeyDown={onTreeKeyDown}
              className="fl-space-tree"
            >
              {sidebarSettled && spaces.map((sp, index) => {
                const open = isSpaceOpen(sp, index)
                const nodes = treesBySpace[sp.id] ?? []
                const active = location.pathname === spacePage(sp.id)
                return (
                  <div key={sp.id} role="treeitem" aria-expanded={open} aria-selected={active}>
                    <div
                      className={cx('fl-tree__row fl-tree__row--space', active && 'is-active')}
                      {...importing.bind(sp)}
                      onContextMenu={desktopApp ? event => {
                        event.preventDefault()
                        setSpaceMenu({ x: event.clientX, y: event.clientY, id: sp.id })
                      } : undefined}
                    >
                      <button
                        type="button"
                        className="fl-tree__caret"
                        aria-label={open ? msg('Collapse {name}', { name: sp.name }) : msg('Expand {name}', { name: sp.name })}
                        onClick={e => {
                          e.stopPropagation()
                          toggleSpace(sp.id, open)
                        }}
                      >
                        <Icon name={open ? 'chevronDown' : 'chevronRight'} size={12} />
                      </button>
                      <Icon name={sp.kind === 'personal' ? 'folder' : 'book'} size={15} />
                      <TreeLink
                        to={spacePage(sp.id)}
                        aria-current={active ? 'page' : undefined}
                        title={treeHint(sp.name, open)}
                        onNavigate={() => setMobileNavOpen(false)}
                        onToggle={() => toggleSpace(sp.id, open)}
                      >
                        {sp.name}
                      </TreeLink>
                      {sp.canCreateDoc && (
                        <div className="fl-tree__actions" onClick={e => e.stopPropagation()}>
                          <IconButton icon="plus" label={msg('New doc in {name}', { name: sp.name })} size="sm" actionKey={newPageKey(sp.id)} onClick={() => create({ spaceId: sp.id })} />
                        </div>
                      )}
                    </div>
                    {open && treeErrors[sp.id] && (
                      <div className="fl-tree__empty" role="alert">
                        {msg('Couldn’t load pages')} <ActionButton onClick={() => loadTree(sp.id)}>{msg('Retry')}</ActionButton>
                      </div>
                    )}
                    {open && !treeErrors[sp.id] && treesBySpace[sp.id] === undefined && (
                      <div className="fl-tree__empty" role="status">
                        <span className="fl-spinner" aria-hidden="true" /> {msg('Loading pages…')}</div>
                    )}
                    {open && !treeErrors[sp.id] && treesBySpace[sp.id] !== undefined && nodes.length === 0 && (
                      <div className="fl-tree__empty" role="none">
                        {sp.canCreateDoc ? (
                          <ActionButton
                            leading={<Icon name="plus" size={15} />}
                            actionKey={newPageKey(sp.id)}
                            onClick={() => create({ spaceId: sp.id })}
                          >
                            {msg('New page')}</ActionButton>
                        ) : <span>{msg('No pages yet')}</span>}
                      </div>
                    )}
                    {open && nodes.length > 0 && (
                      <div className="fl-tree__children">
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

        {navItems.some(item => item.group === 'admin') && <div>
          {!collapsed && <div className="fl-sidebar__group-title"><span>{msg('Workspace')}</span></div>}
          <nav className="fl-sidebar__nav" aria-label={msg('Workspace administration')}>
            {sidebarLinks('admin')}
          </nav>
        </div>}
      </div>

      <div className="fl-sidebar__foot">
        {sidebarLinks('footer')}
        {session?.user ? (
          <>
            <button
              type="button"
              className="fl-sidebar__account"
              aria-haspopup="menu"
              aria-expanded={!!accountMenu}
              aria-label={msg('Account menu for {name}', { name: session.user.name })}
              title={collapsed ? session.user.name : undefined}
              onClick={event => setAccountMenu(accountMenu ? null : event.currentTarget)}
            >
              <Avatar name={session.user.name} src={session.user.avatar} size={28} />
              {!collapsed && <>
                <span className="fl-sidebar__account-name">
                  <strong>{session.user.name}</strong>
                  <span>@{session.user.username}</span>
                </span>
                <Icon name="more" size={16} />
              </>}
            </button>
            <FloatingMenu anchor={spaceMenu && { x: spaceMenu.x, y: spaceMenu.y }} onClose={() => setSpaceMenu(null)} entries={spaceMenu ? [
              { kind: 'item', id: 'open-window', icon: 'windowRestore', label: msg('Open in new window'),
                onSelect: () => desktopApp?.openWindow(spacePage(spaceMenu.id)) },
            ] : []} />
            <FloatingMenu anchor={accountMenu && { element: accountMenu, placement: 'bottom-start' }} onClose={() => setAccountMenu(null)} entries={[
              { kind: 'item', id: 'settings', icon: 'settings', label: msg('Settings'), onSelect: () => { setMobileNavOpen(false); navigate('/settings') } },
              { kind: 'item', id: 'plugins', icon: 'puzzle', label: msg('Plugins'), onSelect: () => { setMobileNavOpen(false); navigate('/plugins') } },
              { kind: 'item', id: 'shortcuts', icon: 'info', label: msg('Keyboard shortcuts'), onSelect: () => setShortcutsOpen(true) },
              { kind: 'item', id: 'help', icon: 'book', label: msg('Help'), onSelect: () => { setMobileNavOpen(false); navigate('/help') } },
              { kind: 'sep', id: 'sep' },
              { kind: 'item', id: 'sign-out', icon: 'logout', label: msg('Sign out'), actionKey: 'sign-out', onSelect: signOut },
            ]} />
          </>
        ) : sessionLoading ? (
          // Until Folio knows who is signed in, show neither an account nor a Sign in button.
          <div className="fl-sidebar__account fl-sidebar__account--pending" role="status" aria-label={msg('Loading account…')}>
            <span className="fl-sidebar__account-avatar" />
            {!collapsed && <span className="fl-sidebar__account-lines"><span /><span /></span>}
          </div>
        ) : (
          <Link to="/login" className="fl-btn fl-btn--primary fl-btn--sm fl-btn--block">
            {msg('Sign in')}
          </Link>
        )}
      </div>
    </aside>
  )

  const sidebar = renderHook('shell.sidebar', { collapsed }, () => defaultSidebar)
  // Dialogs, plugin overlays and import progress, drawn whatever the layout.
  const dialogs = (
    <>
      {importing.ui}
      {importing.busy && <div className="fl-file-hint" role="status"><span className="fl-spinner" /> {msg('Importing pages…')}</div>}
      {renderHook('search.dialog', { open: searchOpen, onClose: () => setSearchOpen(false) }, props => (
        <GlobalSearchDialog {...props} />
      ))}

      {newSpaceOpen && <NewSpaceDialog onClose={() => setNewSpaceOpen(false)} />}
      <Modal open={shortcutsOpen} onClose={() => setShortcutsOpen(false)} title={msg('Keyboard shortcuts')}>
        <div className="fl-shortcuts">
          {[
            [SEARCH_KBD, msg('Open global hybrid & semantic search')],
            [ASK_KBD, msg('Toggle floating Ask AI assistant')],
            [FIND_KBD, msg('Find & replace in active document')],
            ['/', msg('Open Markdown slash command menu')],
            ['/ai', msg('Open inline AI writing copilot')],
            ['?', msg('Toggle this shortcuts reference')],
          ].map(([keys, desc]) => (
            <div key={keys} className="fl-between">
              <span className="fl-small">{desc}</span>
              <kbd className="fl-kbd">{keys}</kbd>
            </div>
          ))}
        </div>
      </Modal>

      {pluginOverlays.map(item => <Fragment key={item.id}>{item.render()}</Fragment>)}
    </>
  )

  const main = (
    <main id="main" tabIndex={-1} className="fl-main">
      {children}
    </main>
  )

  const frame = (
    <div className="fl-shell" onDragOver={preventFileNavigation} onDrop={preventFileNavigation}>
      <a href="#main" className="fl-skip-link">{msg('Skip to content')}</a>
      <div className="fl-shell__body">
        {mobileNavOpen && (
          <div
            className="fl-mobile-scrim"
            aria-hidden="true"
            onClick={() => setMobileNavOpen(false)}
          />
        )}

        {sidebar}

        {!collapsed && (
          <div
            role="separator"
            tabIndex={0}
            aria-orientation="vertical"
            aria-label={msg('Resize sidebar')}
            aria-valuenow={sidebarWidth}
            aria-valuemin={SIDEBAR_WIDTH.min}
            aria-valuemax={SIDEBAR_WIDTH.max}
            className={cx('fl-resize-handle', dragging && 'is-dragging')}
            onPointerDown={onResizePointerDown}
            onPointerMove={onResizePointerMove}
            onPointerUp={onResizePointerUp}
            onPointerCancel={onResizePointerUp}
            onKeyDown={onResizeKeyDown}
            onDoubleClick={() => setSidebarWidth(SIDEBAR_WIDTH.initial)}
          />
        )}

        {main}
      </div>
    </div>
  )

  return (
    <FrameContext value={frameApi}>
      <DocumentMenuProvider>
        <ImpersonationBanner />
        {renderHook('shell.layout', { children: frame, main, page: children, sidebar, pathname: location.pathname }, props => props.children)}
        {dialogs}
      </DocumentMenuProvider>
    </FrameContext>
  )
}

function treeHint(name: string, expanded: boolean) {
  return expanded ? msg('{name} · Double-click to collapse', { name }) : msg('{name} · Double-click to expand', { name })
}
