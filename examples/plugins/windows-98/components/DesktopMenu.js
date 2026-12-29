import React, { useEffect, useLayoutEffect, useRef } from 'react'

const h = React.createElement

export function DesktopMenu({ x, y, strings, onArrange, onLineUp, onRefresh, onProperties, onClose }) {
  const rootRef = useRef(null)
  const closeRef = useRef(onClose)
  useLayoutEffect(() => { closeRef.current = onClose })

  useEffect(() => {
    rootRef.current?.querySelector('button')?.focus()
    const dismiss = event => {
      if (!rootRef.current?.contains(event.target)) closeRef.current(false)
    }
    document.addEventListener('pointerdown', dismiss)
    return () => document.removeEventListener('pointerdown', dismiss)
  }, [])

  const choose = action => {
    onClose(false)
    action()
  }

  const navigate = event => {
    const items = [...rootRef.current.querySelectorAll('[role="menuitem"]')]
    const index = items.indexOf(document.activeElement)
    if (event.key === 'Escape') {
      event.preventDefault()
      onClose(true)
    } else if (['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)) {
      event.preventDefault()
      const next = event.key === 'Home' ? 0
        : event.key === 'End' ? items.length - 1
          : (index + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length
      items[next]?.focus()
    }
  }

  const item = (label, action) => h('button', {
    type: 'button',
    role: 'menuitem',
    className: 'w98-context-item',
    onClick: () => choose(action),
  }, label)

  return h('div', {
    className: 'w98-context-menu',
    role: 'menu',
    'aria-label': strings.desktopMenu,
    ref: rootRef,
    style: { left: x, top: y },
    onKeyDown: navigate,
    onContextMenu: event => event.preventDefault(),
  },
    item(strings.arrangeIcons, onArrange),
    item(strings.lineUpIcons, onLineUp),
    h('div', { className: 'w98-menu-separator', role: 'separator' }),
    item(strings.refresh, onRefresh),
    h('div', { className: 'w98-menu-separator', role: 'separator' }),
    item(strings.desktopProperties, onProperties))
}
