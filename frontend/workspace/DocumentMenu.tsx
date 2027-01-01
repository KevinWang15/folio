import { msg } from '../i18n/messages.ts'
import { useId, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import type { DocumentActionTarget as Target } from '#shared/documents.ts'
import { docPage } from '#shared/pages.ts'
import { desktopApp } from '../desktopApp.ts'
import { ShareModal } from '../editor/ShareModal.tsx'
import { exportDocument } from '../lib/exportDocument.ts'
import { cx } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Button, FloatingMenu, IconButton, type MenuAnchor, type MenuEntry } from '../ui/index.ts'
import type { MenuPlacement } from '../ui/menuPosition.ts'
import { documentChanged, documentMenuKey, favoriteKey, newPageKey } from './documentActions.ts'
import { copyDocumentLink, documentLink, toggleFavorite, trashDocument, useCreatePage } from './documentCommands.ts'
import { useWorkspace } from './WorkspaceProvider.tsx'
import { sidebarPinKey } from './useSidebarPins.ts'
import { MoveDocument, RenameDocument } from './DocumentDialogs.tsx'
import { DocumentMenuContext, useDocumentActions, type MenuOptions, type Overlay } from './documentMenuContext.ts'

const canShare = ({ capabilities: c }: Target) => c.canShare || c.canManageAccess
const favoriteLabel = (doc: Target) => doc.isFavorite ? msg('Remove from favorites') : msg('Add to favorites')

function useCanFavorite() {
  const { session, canGlobal } = useSession()
  return !!session?.user && canGlobal('favorite.write')
}

export function FavoriteButton({ doc, className }: { doc: Target; className?: string }) {
  if (!useCanFavorite()) return null
  return <IconButton icon="star" size="sm" actionKey={favoriteKey(doc.id)} showSharedBusy
    className={cx('fl-document-star', doc.isFavorite && 'is-favorite', className)}
    aria-pressed={doc.isFavorite} label={favoriteLabel(doc)} onClick={() => toggleFavorite(doc)} />
}

export function ShareDocumentButton({ doc }: { doc: Target }) {
  const { open } = useDocumentActions()
  if (!canShare(doc)) return null
  return <>
    <span className="fl-topbar__sep" />
    <Button size="sm" variant="primary" icon="share" aria-label={msg('Share document')} onClick={() => open({ kind: 'share', doc })}>
      <span className="fl-hide-mobile">{msg('Share')}</span>
    </Button>
  </>
}

export function DocumentMenuButton({ label, placement = 'bottom-end', ...options }: MenuOptions & { label?: string; placement?: MenuPlacement }) {
  const { trigger, open } = useDocumentActions()
  const id = useId()
  return <IconButton icon="more" label={label ?? msg('Actions for {name}', { name: options.doc.title })} size="sm"
    aria-haspopup="menu" aria-expanded={id === trigger} actionKey={documentMenuKey(options.doc.id)} showSharedBusy
    onClick={event => open({ kind: 'menu', ...options, trigger: id,
      anchor: { element: event.currentTarget, placement } })} />
}

// One menu and at most one dialog per frame, independent of list and tree size.
export function DocumentMenuProvider({ children }: { children: ReactNode }) {
  const { key } = useLocation()
  const [overlay, setOverlay] = useState<Overlay>()
  const [route, setRoute] = useState(key)
  if (route !== key) {
    setRoute(key)
    setOverlay(undefined)
  }
  const close = () => setOverlay(undefined)
  const open = (next: Overlay) => {
    if (next.kind === 'menu' && next.trigger && overlay?.kind === 'menu' && next.trigger === overlay.trigger) close()
    else setOverlay(next)
  }
  return <DocumentMenuContext value={{ trigger: overlay?.kind === 'menu' ? overlay.trigger : undefined, open }}>
    {children}
    {overlay?.kind === 'menu' && <DocumentMenu {...overlay} onClose={close} />}
    {overlay?.kind === 'share' && <ShareModal documentId={overlay.doc.id} documentTitle={overlay.doc.title}
      canShare={overlay.doc.capabilities.canShare} canManageAccess={overlay.doc.capabilities.canManageAccess}
      onClose={() => { close(); documentChanged() }} />}
    {overlay?.kind === 'rename' && <RenameDocument doc={overlay.doc} shareRef={overlay.shareRef} onClose={close} />}
    {overlay?.kind === 'move' && <MoveDocument doc={overlay.doc} onClose={close} />}
  </DocumentMenuContext>
}

function DocumentMenu({ doc, shareRef, allowExport = true, editorEntries, anchor, onClose }:
  MenuOptions & { anchor: MenuAnchor; onClose: () => void }) {
  const { open } = useDocumentActions()
  const { create, duplicate } = useCreatePage()
  const canFavorite = useCanFavorite()
  const { id, capabilities: caps } = doc
  const key = documentMenuKey(id)
  const { pins, setPinned } = useWorkspace()
  const pinned = pins?.some(pin => pin.id === id)
  const entries: MenuEntry[] = []
  const group = (...items: (MenuEntry | false)[]) => {
    const enabled = items.filter(item => item !== false)
    if (!enabled.length) return
    if (entries.length && entries.at(-1)?.kind !== 'label') entries.push({ kind: 'sep', id: 'before-' + enabled[0].id })
    entries.push(...enabled)
  }

  const more: MenuEntry[] = []
  if (editorEntries) group(...editorEntries.layout)
  else entries.push({ kind: 'label', id: 'title', label: doc.title })

  // Temporary grants never participate in account actions or copied links.
  if (!shareRef) group(
    { kind: 'item', id: 'copy', icon: 'link', label: msg('Copy document link'), onSelect: () => copyDocumentLink(id) },
    caps.canWrite && { kind: 'item', id: 'move', icon: 'move', label: msg('Move to…'),
      onSelect: () => open({ kind: 'move', doc }) },
    canFavorite && pinned !== undefined && { kind: 'item', id: 'pin', icon: 'pin', label: pinned ? msg('Unpin from sidebar') : msg('Pin to sidebar'),
      actionKey: sidebarPinKey(id), onSelect: () => setPinned(id, !pinned) },
    canFavorite && { kind: 'item', id: 'favorite', icon: 'star', label: favoriteLabel(doc),
      actionKey: favoriteKey(id), onSelect: () => toggleFavorite(doc) },
  )
  // In the desktop app, a window of the app's own, beside this one.
  if (!shareRef) more.push(desktopApp
    ? { kind: 'item', id: 'open', icon: 'windowRestore', label: msg('Open in new window'), onSelect: () => desktopApp?.openWindow(docPage(id)) }
    : { kind: 'item', id: 'open', icon: 'externalLink', label: msg('Open in new tab'),
        onSelect: () => { window.open(documentLink(id), '_blank', 'noopener,noreferrer') } })
  if (caps.canWrite) more.push({ kind: 'item', id: 'rename', icon: 'edit', label: msg('Rename'),
    onSelect: () => open({ kind: 'rename', doc, shareRef }) })
  if (!shareRef && caps.canCreateChild) more.push({ kind: 'item', id: 'subpage', icon: 'plus', label: msg('Add subpage'),
    actionKey: newPageKey(doc.spaceId, id), onSelect: () => create({ spaceId: doc.spaceId, parentId: id }) })
  if (!shareRef && caps.canDuplicate) more.push({ kind: 'item', id: 'duplicate', icon: 'copy', label: msg('Duplicate'),
    actionKey: key, onSelect: () => duplicate(id) })

  const downloads: MenuEntry[] = [
    { kind: 'item', id: 'export-md', icon: 'file', actionKey: key, label: 'Markdown (.md)',
      onSelect: () => exportDocument(doc, 'md', shareRef) },
    { kind: 'item', id: 'export-html', icon: 'code', actionKey: key, label: 'HTML (.html)',
      onSelect: () => exportDocument(doc, 'html', shareRef) },
  ]
  group(
    allowExport && { kind: 'submenu', id: 'download', icon: 'download', label: msg('Download as'), entries: downloads },
    ...editorEntries?.output ?? [],
  )
  // The editor topbar always shows Share next to this menu.
  group(
    !shareRef && !editorEntries && canShare(doc) && { kind: 'item', id: 'share', icon: 'share', label: msg('Sharing and permissions'),
      onSelect: () => open({ kind: 'share', doc }) },
    ...editorEntries?.details ?? [],
  )
  if (editorEntries) {
    more.push(...editorEntries.more)
    if (more.length) group({ kind: 'submenu', id: 'more', label: msg('More'), icon: 'more', entries: more })
  } else group(...more)
  if (!shareRef && caps.canDelete) group(
    { kind: 'item', id: 'trash', icon: 'trash', label: msg('Move to Trash'), danger: true,
      actionKey: key, onSelect: () => trashDocument(doc) },
  )
  if (!editorEntries) entries.push({ kind: 'custom', id: 'shortcuts', content: <div className="fl-doc-menu-keys" aria-hidden="true">
    {msg('↑↓ Select')} <span>{msg('Enter Confirm')}</span> {msg('Esc Close')}</div> })
  return <FloatingMenu anchor={anchor} entries={entries} onClose={onClose} />
}
