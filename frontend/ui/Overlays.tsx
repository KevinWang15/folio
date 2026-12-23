import { useEffect, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../lib/utils.ts'
import { Icon, type IconName } from './Icon.tsx'
import { IconButton } from './Primitives.tsx'

export function Modal({
  open,
  onClose,
  title,
  wide = false,
  variant = 'modal',
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  title?: string
  wide?: boolean
  variant?: 'modal' | 'drawer' | 'search'
  footer?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)

  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open && !dialog.open) {
      dialog.showModal()
    } else if (!open && dialog.open) {
      dialog.close()
    }
  }, [open])

  if (!open) return null

  return (
    <dialog
      ref={ref}
      className={cx(
        'fl-dialog',
        wide && 'fl-dialog--wide',
        variant === 'drawer' && 'fl-dialog--drawer',
        variant === 'search' && 'fl-dialog--search',
      )}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onClick={e => {
        if (e.target === ref.current) onClose()
      }}
    >
      <div className="fl-dialog__shell">
        {title && (
          <header className="fl-dialog__head">
            <h2 className="fl-dialog__title">{title}</h2>
            <IconButton icon="close" label="Close" size="sm" onClick={onClose} />
          </header>
        )}
        <div className="fl-dialog__body">{children}</div>
        {footer && <footer className="fl-dialog__foot">{footer}</footer>}
      </div>
    </dialog>
  )
}

export type MenuEntry =
  | { kind: 'item'; id: string; label: string; icon?: IconName; danger?: boolean; disabled?: boolean; onSelect: () => void }
  | { kind: 'sep'; id: string }
  | { kind: 'label'; id: string; label: string }

export function FloatingMenu({
  anchor,
  entries,
  onClose,
}: {
  anchor: { x: number; y: number } | null
  entries: readonly MenuEntry[]
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!anchor) return
    const onPointerDown = (e: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(e.target as Node)) onClose()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown)
    }
  }, [anchor, onClose])

  if (!anchor) return null

  const left = Math.min(anchor.x, window.innerWidth - 230)
  const top = Math.min(anchor.y, window.innerHeight - 280)

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="fl-menu"
      style={{ left: Math.max(8, left), top: Math.max(8, top) }}
    >
      {entries.map(entry => {
        if (entry.kind === 'sep') return <div key={entry.id} className="fl-menu__sep" />
        if (entry.kind === 'label') return <div key={entry.id} className="fl-menu__label">{entry.label}</div>
        return (
          <button
            key={entry.id}
            type="button"
            role="menuitem"
            disabled={entry.disabled}
            className={cx('fl-menu__item', entry.danger && 'fl-menu__item--danger')}
            onClick={() => {
              onClose()
              entry.onSelect()
            }}
          >
            {entry.icon && <Icon name={entry.icon} size={15} />}
            <span>{entry.label}</span>
          </button>
        )
      })}
    </div>,
    document.body,
  )
}
