import { useId, useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import type { DocumentActionTarget as Target } from '#shared/documents.ts'
import { ShareModal } from '../editor/ShareModal.tsx'
import { exportDocument } from '../lib/exportDocument.ts'
import { cx } from '../lib/utils.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Button, FloatingMenu, IconButton, type MenuAnchor, type MenuEntry } from '../ui/index.ts'
import type { MenuPlacement } from '../ui/menuPosition.ts'
import { documentChanged, documentMenuKey, favoriteKey, newPageKey } from './documentActions.ts'
import { copyDocumentLink, documentLink, toggleFavorite, trashDocument, useCreatePage } from './documentCommands.ts'
import { MoveDocument, RenameDocument } from './DocumentDialogs.tsx'
import { DocumentMenuContext, useDocumentActions, type MenuOptions, type Overlay } from './documentMenuContext.ts'

const canShare = ({ capabilities: c }: Target) => c.canShare || c.canManageAccess
const favoriteLabel = (doc: Target) => doc.isFavorite ? 'Remove from favorites' : 'Add to favorites'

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
    <Button size="sm" variant="primary" icon="share" aria-label="Share document" onClick={() => open({ kind: 'share', doc })}>
      <span className="fl-hide-mobile">Share</span>
    </Button>
  </>
}

export function DocumentMenuButton({ label, placement = 'bottom-end', ...options }: MenuOptions & { label?: string; placement?: MenuPlacement }) {
  const { trigger, open } = useDocumentActions()
  const id = useId()
  return <IconButton icon="more" label={label ?? 'Actions for ' + options.doc.title} size="sm"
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
  const entries: MenuEntry[] = [{ kind: 'label', id: 'title', label: doc.title }]
  const group = (...items: (MenuEntry | false)[]) => {
    const enabled = items.filter(item => item !== false)
    if (!enabled.length) return
    if (entries.length > 1) entries.push({ kind: 'sep', id: 'before-' + enabled[0].id })
    entries.push(...enabled)
  }

  // A share session is scoped to the shared page. Never copy that session
  // into a URL or offer account-only actions based on its temporary grant.
  if (!shareRef) group(
    { kind: 'item', id: 'open', icon: 'externalLink', label: 'Open in new tab',
      onSelect: () => { window.open(documentLink(id), '_blank', 'noopener,noreferrer') } },
    canFavorite && { kind: 'item', id: 'favorite', icon: 'star', label: favoriteLabel(doc),
      actionKey: favoriteKey(id), onSelect: () => toggleFavorite(doc) },
    canShare(doc) && { kind: 'item', id: 'share', icon: 'users', label: 'Sharing and permissions',
      onSelect: () => open({ kind: 'share', doc }) },
    { kind: 'item', id: 'copy', icon: 'link', label: 'Copy document link', onSelect: () => copyDocumentLink(id) },
  )
  group(
    caps.canWrite && { kind: 'item', id: 'rename', icon: 'edit', label: 'Rename',
      onSelect: () => open({ kind: 'rename', doc, shareRef }) },
    !shareRef && caps.canWrite && { kind: 'item', id: 'move', icon: 'move', label: 'Move to…',
      onSelect: () => open({ kind: 'move', doc }) },
    !shareRef && caps.canCreateChild && { kind: 'item', id: 'subpage', icon: 'plus', label: 'Add subpage',
      actionKey: newPageKey(doc.spaceId, id), onSelect: () => create({ spaceId: doc.spaceId, parentId: id }) },
    !shareRef && caps.canDuplicate && { kind: 'item', id: 'duplicate', icon: 'copy', label: 'Duplicate',
      actionKey: key, onSelect: () => duplicate(id) },
  )
  if (editorEntries) group(...editorEntries)
  if (allowExport) group(
    { kind: 'item', id: 'export-md', icon: 'download', actionKey: key, label: 'Export Markdown (.md)',
      onSelect: () => exportDocument(doc, 'md', shareRef) },
    !!editorEntries && { kind: 'item', id: 'export-html', icon: 'download', actionKey: key, label: 'Export HTML (.html)',
      onSelect: () => exportDocument(doc, 'html', shareRef) },
  )
  if (!shareRef && caps.canDelete) group(
    { kind: 'item', id: 'trash', icon: 'trash', label: 'Move to Trash', danger: true,
      actionKey: key, onSelect: () => trashDocument(doc) },
  )
  entries.push({ kind: 'custom', id: 'shortcuts', content: <div className="fl-doc-menu-keys" aria-hidden="true">
    ↑↓ Select <span>Enter Confirm</span> Esc Close
  </div> })
  return <FloatingMenu anchor={anchor} entries={entries} onClose={onClose} />
}
