import React, { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { useLocale } from '@folio/host'
import { STRINGS } from './strings.js'

const h = React.createElement

// Folio's main places. My Spaces is a folder window rather than a page; the rest open their page.
export const APP_ITEMS = [
  { to: '/', key: 'home', icon: 'home' },
  { to: '/__w98/explorer', accessory: 'explorer', key: 'spaces', icon: 'folder' },
  { to: '/ask', key: 'ask', icon: 'ask' },
  { to: '/notifications', key: 'notifications', icon: 'inbox' },
  { to: '/trash', key: 'trash', icon: 'trash' },
  { to: '/settings', key: 'settings', icon: 'settings' },
  { to: '/help', key: 'help', icon: 'help' },
  { to: '/plugins', key: 'plugins', icon: 'plugins' },
]

export function WindowsMark() {
  return h('span', { className: 'w98-windows-mark', 'aria-hidden': true },
    h('span', { className: 'w98-pane w98-pane-red' }),
    h('span', { className: 'w98-pane w98-pane-green' }),
    h('span', { className: 'w98-pane w98-pane-blue' }),
    h('span', { className: 'w98-pane w98-pane-yellow' }))
}

export function MenuIcon({ name }) {
  return h('span', { className: `w98-menu-icon w98-menu-icon-${name}`, 'aria-hidden': true })
}

export function Taskbar({ windows, activeId, userName, onOpen, onTask, onFind, onCloseAll, onRun, onLogOff, onShutDown, onDateTime }) {
  const locale = useLocale()
  const strings = STRINGS[locale]
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const rootRef = useRef(null)
  const startRef = useRef(null)
  const menuRef = useRef(null)
  const itemsRef = useRef(null)

  // Like Windows 98's "Show small icons in Start menu", taken when the menu wouldn't fit above the taskbar
  // with large icons. A menu still too tall scrolls. Measured before paint, so the menu never jumps.
  useLayoutEffect(() => {
    if (!open) return undefined
    const fit = () => {
      menuRef.current.removeAttribute('data-small-icons')
      const items = itemsRef.current
      if (items.scrollHeight > items.clientHeight) menuRef.current.setAttribute('data-small-icons', '')
    }
    fit()
    window.addEventListener('resize', fit)
    return () => window.removeEventListener('resize', fit)
  }, [open])

  useEffect(() => {
    const timer = window.setInterval(() => setNow(new Date()), 1000)
    return () => window.clearInterval(timer)
  }, [])

  useEffect(() => {
    if (!open) return undefined
    const onPointerDown = event => {
      if (!rootRef.current?.contains(event.target)) setOpen(false)
    }
    const onKeyDown = event => {
      if (event.key === 'Escape') {
        setOpen(false)
        startRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open])

  // A Start menu entry: choosing it closes the menu first.
  const startItem = (icon, label, action, disabled = false) => h('button', {
    type: 'button',
    role: 'menuitem',
    className: 'w98-start-item',
    disabled,
    onClick: () => {
      setOpen(false)
      action()
    },
  }, h(MenuIcon, { name: icon }), h('span', null, label))
  const separator = () => h('div', { className: 'w98-menu-separator', role: 'separator' })

  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(now)

  return h('div', { className: 'w98-taskbar', ref: rootRef },
    open && h('div', { className: 'w98-start-menu', id: 'w98-start-menu', role: 'menu', 'aria-label': strings.startMenu, ref: menuRef },
      h('div', { className: 'w98-start-brand', 'aria-hidden': true },
        h('span', null, 'Folio'), h('strong', null, '98')),
      h('div', { className: 'w98-start-items', ref: itemsRef },
        APP_ITEMS.map((item, index) => h(React.Fragment, { key: item.to },
          index === APP_ITEMS.length - 1 && separator(),
          startItem(item.icon, strings[item.key], () => onOpen(item)))),
        separator(),
        startItem('search', strings.find, onFind),
        startItem('run', strings.run, onRun),
        startItem('close', strings.closeAll, onCloseAll, windows.length === 0),
        separator(),
        userName && startItem('logoff', strings.logOff.replace('{name}', userName), onLogOff),
        startItem('shutdown', strings.shutDown, onShutDown))),
    h('button', {
      type: 'button',
      className: `w98-start-button${open ? ' w98-pressed' : ''}`,
      ref: startRef,
      'aria-expanded': open,
      'aria-controls': 'w98-start-menu',
      'aria-haspopup': 'menu',
      onClick: () => setOpen(value => !value),
    }, h(WindowsMark), h('strong', null, strings.start)),
    h('div', { className: 'w98-taskbar-divider', 'aria-hidden': true }),
    h('button', {
      type: 'button',
      className: 'w98-quick-launch',
      title: strings.home,
      'aria-label': strings.home,
      onClick: () => onOpen(APP_ITEMS[0]),
    }, h(MenuIcon, { name: 'home' })),
    h('div', { className: 'w98-taskbar-tasks', role: 'group', 'aria-label': strings.openWindows },
      windows.map(item => {
        const active = item.id === activeId && !item.minimized
        // Clicking restores a minimized window, minimizes the one in front, and brings any other to the front.
        const action = item.minimized ? strings.restore : active ? strings.minimize : null
        return h('button', {
          type: 'button',
          key: item.id,
          className: `w98-task-button${active ? ' w98-active' : ''}`,
          'aria-label': action ? `${action} ${item.title}` : item.title,
          'aria-pressed': active,
          title: item.title,
          onClick: () => onTask(item.id),
        }, h(MenuIcon, { name: item.icon }), h('span', null, item.title))
      })),
    h('div', { className: 'w98-system-tray' },
      h('span', { className: 'w98-volume', 'aria-hidden': true }),
      h('button', {
        type: 'button',
        className: 'w98-clock-button',
        'aria-label': 'Date/Time Properties',
        title: `${now.toLocaleDateString(locale)} — double-click for Date/Time Properties`,
        onDoubleClick: onDateTime,
        onKeyDown: event => {
          if (event.key === 'Enter') onDateTime()
        },
      }, h('time', { dateTime: now.toISOString() }, time))))
}
