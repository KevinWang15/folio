import { autoUpdate } from '@floating-ui/react-dom'
import { useEffect, useId, useLayoutEffect, useRef, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { cx } from '../lib/utils.ts'
import { floatingHost, showModalWithToasts } from './floatingHost.ts'
import { menuPosition, type MenuPlacement } from './menuPosition.ts'
import { Icon, type IconName } from './Icon.tsx'
import { ActionButton, IconButton } from './Primitives.tsx'

export function Modal({
  open,
  onClose,
  title,
  ariaLabel,
  wide = false,
  narrowDrawer = false,
  variant = 'modal',
  dismissOnBackdrop = true,
  footer,
  children,
}: {
  open: boolean
  onClose: () => void
  title?: string
  ariaLabel?: string
  wide?: boolean
  narrowDrawer?: boolean
  variant?: 'modal' | 'drawer' | 'search'
  dismissOnBackdrop?: boolean
  footer?: ReactNode
  children: ReactNode
}) {
  const ref = useRef<HTMLDialogElement>(null)
  const dirtyRef = useRef(false)
  const titleId = useId()

  useLayoutEffect(() => {
    const dialog = ref.current
    if (!dialog) return
    if (open) {
      dirtyRef.current = false
      return showModalWithToasts(dialog)
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  // Keep `<dialog>` mounted so closing invokes native `dialog.close()` and restores focus to the trigger.
  return (
    <dialog
      ref={ref}
      aria-labelledby={title ? titleId : undefined}
      aria-label={!title ? (ariaLabel ?? (variant === 'search' ? 'Global search' : 'Dialog')) : undefined}
      className={cx(
        'fl-dialog',
        wide && 'fl-dialog--wide',
        variant === 'drawer' && 'fl-dialog--drawer',
        variant === 'drawer' && narrowDrawer && 'fl-dialog--drawer-sm',
        variant === 'search' && 'fl-dialog--search',
      )}
      onCancel={e => {
        e.preventDefault()
        onClose()
      }}
      onPointerDown={e => {
        if (dismissOnBackdrop && e.target === ref.current && !dirtyRef.current) {
          onClose()
        }
      }}
      onInput={() => {
        if (variant !== 'search') dirtyRef.current = true
      }}
    >
      {open && (
        <div className="fl-dialog__shell">
          {title && (
            <header className="fl-dialog__head">
              <h2 id={titleId} className="fl-dialog__title">{title}</h2>
              <IconButton icon="close" label="Close" size="sm" onClick={onClose} />
            </header>
          )}
          <div className="fl-dialog__body">{children}</div>
          {footer && <footer className="fl-dialog__foot">{footer}</footer>}
        </div>
      )}
    </dialog>
  )
}

export type MenuEntry =
  | {
      kind: 'item'
      id: string
      label: ReactNode
      icon?: IconName
      danger?: boolean
      disabled?: boolean
      checked?: boolean
      radio?: boolean
      actionKey?: string
      onSelect: () => void | Promise<void>
    }
  | { kind: 'sep'; id: string }
  | { kind: 'label'; id: string; label: string }
  | { kind: 'custom'; id: string; content: ReactNode }

export type MenuAnchor =
  | { element: Element; placement: MenuPlacement }
  | { x: number; y: number; element?: never }

function FloatingMenuBody({
  anchor,
  entries,
  returnFocusTo,
  onClose,
}: {
  anchor: MenuAnchor
  entries: readonly MenuEntry[]
  returnFocusTo?: HTMLElement | null
  onClose: () => void
}) {
  const menuRef = useRef<HTMLDivElement>(null)
  const triggerRef = useRef<HTMLElement | null>(null)

  useLayoutEffect(() => {
    const fallbackEl = anchor.element instanceof HTMLElement && anchor.element.matches('[aria-haspopup="menu"]')
      ? anchor.element
      : document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null
    triggerRef.current = returnFocusTo ?? fallbackEl
  }, [returnFocusTo, anchor.element])

  useLayoutEffect(() => {
    const el = menuRef.current
    if (!el) return
    const position = () => {
      const { left, top, maxHeight } = menuPosition(
        { width: window.innerWidth, height: window.innerHeight },
        { width: el.offsetWidth, height: el.scrollHeight + el.offsetHeight - el.clientHeight },
        anchor.element ? { bounds: anchor.element.getBoundingClientRect(), placement: anchor.placement } : anchor,
      )
      Object.assign(el.style, { left: `${left}px`, top: `${top}px`, maxHeight: `${maxHeight}px` })
    }
    if (anchor.element) return autoUpdate(anchor.element, el, position)
    position()
    window.addEventListener('resize', position)
    return () => window.removeEventListener('resize', position)
  }, [anchor, entries.length])

  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  useEffect(() => {
    const menu = menuRef.current
    const items = () =>
      Array.from(menu?.querySelectorAll<HTMLButtonElement>('button:enabled') ?? [])

    const selected = menu?.querySelector<HTMLButtonElement>('[role="menuitemradio"][aria-checked="true"]')
    ;(selected ?? items()[0])?.focus()

    const restoreFocus = () => {
      const target = triggerRef.current
      if (target && target.isConnected) {
        requestAnimationFrame(() => target.focus())
      }
    }

    const onPointerDown = (e: PointerEvent) => {
      if (anchor.element?.matches('[aria-haspopup="menu"]') && anchor.element.contains(e.target as Node)) return
      if (menu && !menu.contains(e.target as Node)) onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault()
        e.stopPropagation()
        onCloseRef.current()
        restoreFocus()
        return
      }
      if (e.key === 'Tab') {
        onCloseRef.current()
        return
      }
      const list = items()
      if (list.length === 0) return
      const activeIdx = list.indexOf(document.activeElement as HTMLButtonElement)
      if (e.key === 'ArrowDown') {
        e.preventDefault()
        list[(activeIdx + 1 + list.length) % list.length]?.focus()
      } else if (e.key === 'ArrowUp') {
        e.preventDefault()
        list[(activeIdx - 1 + list.length) % list.length]?.focus()
      } else if (e.key === 'Home') {
        e.preventDefault()
        list[0]?.focus()
      } else if (e.key === 'End') {
        e.preventDefault()
        list[list.length - 1]?.focus()
      }
    }

    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [anchor.element])

  return createPortal(
    <div
      ref={menuRef}
      role="menu"
      className="fl-menu"
    >
      {entries.map(entry => {
        if (entry.kind === 'custom') return <div key={entry.id} className="fl-menu__custom">{entry.content}</div>
        if (entry.kind === 'sep') return <div key={entry.id} role="separator" className="fl-menu__sep" />
        if (entry.kind === 'label') return <div key={entry.id} role="presentation" className="fl-menu__label">{entry.label}</div>
        return (
          <ActionButton
            key={entry.id}
            actionKey={entry.actionKey}
            type="button"
            role={entry.radio ? 'menuitemradio' : entry.checked === undefined ? 'menuitem' : 'menuitemcheckbox'}
            aria-checked={entry.checked}
            disabled={entry.disabled}
            className={cx('fl-menu__item', entry.danger && 'fl-menu__item--danger')}
            onClick={() => {
              onClose()
              return entry.onSelect()
            }}
          >
            {entry.icon && <Icon name={entry.icon} size={15} />}
            <span>{entry.label}</span>
            {entry.checked && <Icon name="check" size={15} style={{ marginLeft: 'auto' }} />}
          </ActionButton>
        )
      })}
    </div>,
    floatingHost(anchor.element),
  )
}

export function FloatingMenu({
  anchor,
  entries,
  returnFocusTo,
  onClose,
}: {
  anchor: MenuAnchor | null
  entries: readonly MenuEntry[]
  returnFocusTo?: HTMLElement | null
  onClose: () => void
}) {
  if (!anchor) return null
  return <FloatingMenuBody anchor={anchor} entries={entries} returnFocusTo={returnFocusTo} onClose={onClose} />
}
