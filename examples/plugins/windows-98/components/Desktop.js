import React, { useEffect, useEffectEvent, useRef, useState } from 'react'
import { useLocation } from 'react-router'
import { navigate, openSearch, useLocale, usePinnedPages, useSession } from '@folio/host'
import { APP_ITEMS, MenuIcon, STRINGS, Taskbar, languageOf } from './Taskbar.js'
import { ErrorDialog, PowerOff, RunDialog, ShutdownDialog, Winver } from './Accessories.js'
import { DateTimeProperties, DisplayProperties } from './Properties.js'
import { DesktopMenu } from './DesktopMenu.js'
import { Explorer } from './Explorer.js'
import { FlyingWindows } from './Screensaver.js'
import { Paint } from './Paint.js'
import { ToastStack } from './Toasts.js'
import { WindowFrame } from './WindowFrame.js'
import { Notepad } from './Notepad.js'
import { useDesktopShowing } from './presence.js'
import {
  ACCESSORIES,
  SETTINGS_KEY,
  accessoryRect,
  appFor,
  cascadedRect,
  desktopMetrics,
  firstRect,
  iconFor,
  loadSettings,
  locationFor,
  shortcutsFor,
} from './window-layout.js'

const h = React.createElement

const COMMANDS = ['winver', 'notepad', 'mspaint', 'control', 'explorer']

/**
 * The desktop, in place of Folio's frame. Every window shows its own page through PageView and goes where
 * its links go; the window in front keeps the app's address in step with it.
 */
export function Desktop() {
  useDesktopShowing()
  const location = useLocation()
  const locale = useLocale()
  const { session, signOut } = useSession()
  const strings = STRINGS[languageOf(locale)]
  const quickItems = shortcutsFor(usePinnedPages() ?? [])
  const desktopRef = useRef(null)
  const activeRef = useRef('win-1')
  const nextId = useRef(2)
  const [windows, setWindows] = useState(() => [{
    id: 'win-1',
    ...locationFor(location),
    rect: firstRect(),
    maximized: window.innerWidth < 700,
    minimized: false,
  }])
  const [order, setOrder] = useState(['win-1'])
  const [activeId, setActiveId] = useState('win-1')
  const [titles, setTitles] = useState({})
  const [selectedIcons, setSelectedIcons] = useState([])
  // How the icons are arranged, as their ids, or null for the standard order. Shortcuts added later go last.
  const [arrangement, setArrangement] = useState(null)
  const [contextMenu, setContextMenu] = useState(null)
  const [marquee, setMarquee] = useState(null)
  const marqueeRef = useRef(null)
  const [settings, setSettings] = useState(loadSettings)
  const [saverActive, setSaverActive] = useState(false)
  const [powerOff, setPowerOff] = useState(false)
  const [shutdownOpen, setShutdownOpen] = useState(false)

  useEffect(() => {
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)) } catch { /* storage may be off */ }
  }, [settings])

  const desktopItems = [...APP_ITEMS, ...quickItems]
  const rank = item => {
    const index = arrangement?.indexOf(item.id ?? item.to) ?? -1
    return index < 0 ? Infinity : index
  }
  const iconOrder = arrangement ? [...desktopItems].sort((a, b) => rank(a) - rank(b)) : desktopItems


  // Stable callbacks per window for its page: the page's title, and where its links and redirects go. A
  // window goes there; if it is in front, the app's address goes too, so the address shows the front page.
  const windowCallbacks = useRef(new Map())
  const callbacksFor = id => {
    if (!windowCallbacks.current.has(id)) {
      windowCallbacks.current.set(id, {
        onTitle: title => setTitles(current => current[id] === title ? current : { ...current, [id]: title }),
        onNavigate: (to, { replace }) => {
          setWindows(current => current.map(item => item.id === id ? { ...item, ...to } : item))
          if (activeRef.current === id) navigate(`${to.pathname}${to.search}${to.hash}`, { replace })
        },
      })
    }
    return windowCallbacks.current.get(id)
  }

  useEffect(() => {
    if (powerOff || settings.screensaver !== 'flying') return undefined
    let timer
    const schedule = () => {
      window.clearTimeout(timer)
      if (!saverActive) timer = window.setTimeout(() => setSaverActive(true), settings.idleMinutes * 60_000)
    }
    const activity = () => {
      if (saverActive) setSaverActive(false)
      schedule()
    }
    const events = ['pointerdown', 'pointermove', 'keydown', 'wheel', 'touchstart']
    events.forEach(name => window.addEventListener(name, activity, { passive: true }))
    schedule()
    return () => {
      window.clearTimeout(timer)
      events.forEach(name => window.removeEventListener(name, activity))
    }
  }, [settings.screensaver, settings.idleMinutes, saverActive, powerOff])

  // The app's address shows the page in the front window, so reloading, or copying the address, gets it.
  const showAddressOf = item => {
    if (!item || item.app) return
    const path = `${item.pathname}${item.search}${item.hash}`
    if (path !== `${location.pathname}${location.search}${location.hash}`) navigate(path, { replace: true })
  }

  const openWindow = target => {
    const targetLocation = locationFor(target)
    const id = `win-${nextId.current++}`
    const bounds = desktopMetrics(desktopRef.current)
    activeRef.current = id
    setActiveId(id)
    setWindows(current => [...current, {
      id,
      ...targetLocation,
      rect: cascadedRect(id, bounds),
      maximized: bounds.width < 700,
      minimized: false,
    }])
    setOrder(current => [...current, id])
    showAddressOf(targetLocation)
  }

  const openDesktopItem = item => {
    if (item.accessory) openAccessory(item.accessory)
    else openWindow(item.to)
  }

  // When the app's address changes (back, forward, or a typed address), the front window goes there; with no
  // window in front, a new one opens.
  const followAddress = useEffectEvent(() => {
    if (!activeRef.current) {
      openWindow(location)
      return
    }
    const id = activeRef.current
    setWindows(current => current.map(item => {
      if (item.id !== id) return item
      if (item.pathname === location.pathname && item.search === location.search && item.hash === location.hash) return item
      return { ...item, ...locationFor(location) }
    }))
  })
  useEffect(() => followAddress(), [location])

  const focusWindow = id => {
    if (activeRef.current !== id) showAddressOf(windows.find(item => item.id === id))
    activeRef.current = id
    setActiveId(id)
    setWindows(current => current.map(item => item.id === id ? { ...item, minimized: false } : item))
    setOrder(current => current[current.length - 1] === id ? current : [...current.filter(item => item !== id), id])
  }

  const nextVisible = (excludedId, currentWindows = windows) => order.slice().reverse().find(id => {
    if (id === excludedId) return false
    const item = currentWindows.find(candidate => candidate.id === id)
    return item && !item.minimized
  }) ?? null

  const minimizeWindow = id => {
    const next = nextVisible(id)
    setWindows(current => current.map(item => item.id === id ? { ...item, minimized: true } : item))
    if (activeRef.current === id) {
      activeRef.current = next
      setActiveId(next)
      showAddressOf(windows.find(item => item.id === next))
    }
  }

  const closeWindow = id => {
    windowCallbacks.current.delete(id)
    const remaining = windows.filter(item => item.id !== id)
    const next = nextVisible(id, remaining)
    setWindows(remaining)
    setOrder(current => current.filter(item => item !== id))
    if (activeRef.current === id) {
      activeRef.current = next
      setActiveId(next)
      showAddressOf(windows.find(item => item.id === next))
    }
  }

  const closeAll = () => {
    activeRef.current = null
    setActiveId(null)
    setWindows([])
    setOrder([])
  }

  // Accessory windows keep only their name and options; their content is drawn from them each render.
  const openAccessory = (name, options = {}) => {
    const definition = ACCESSORIES[name]
    const id = `win-${nextId.current++}`
    const bounds = desktopMetrics(desktopRef.current)
    activeRef.current = id
    setActiveId(id)
    setWindows(current => [...current, {
      id,
      app: name,
      options,
      title: definition.title,
      icon: definition.icon,
      pathname: `/__w98/${name}`,
      search: '',
      hash: '',
      rect: accessoryRect(id, bounds, definition.width, definition.height),
      fixed: !['notepad', 'mspaint', 'explorer'].includes(name),
      maximized: false,
      minimized: false,
    }])
    setOrder(current => [...current, id])
  }

  const accessoryPage = item => {
    const close = () => closeWindow(item.id)
    switch (item.app) {
      case 'run': return h(RunDialog, { onClose: close, onRun: command => { close(); executeCommand(command) } })
      case 'error': return h(ErrorDialog, { command: item.options.command, onClose: close })
      case 'winver': return h(Winver, { userName: session?.user?.name, onClose: close })
      case 'explorer': return h(Explorer, { onOpen: openWindow })
      case 'notepad': return h(Notepad, { onClose: close })
      case 'mspaint': return h(Paint)
      case 'control': return h(DisplayProperties, {
        settings,
        onClose: close,
        onApply: next => {
          setSettings(next)
          if (next.screensaver !== 'flying') setSaverActive(false)
        },
        onPreview: () => setSaverActive(true),
      })
      case 'datetime': return h(DateTimeProperties, { onClose: close })
      default: return null
    }
  }

  // Run opens the accessories by name, and Folio paths such as /settings in a window.
  const executeCommand = value => {
    const original = value.trim()
    const command = original.toLowerCase().replace(/\.exe$/, '')
    if (COMMANDS.includes(command)) openAccessory(command)
    else if (original.startsWith('/') && !original.startsWith('//')) openWindow(original)
    else openAccessory('error', { command: original })
  }


  const toggleMaximize = id => {
    setWindows(current => current.map(item => item.id === id ? { ...item, maximized: !item.maximized, minimized: false } : item))
  }

  const updateRect = (id, rect) => {
    setWindows(current => current.map(item => item.id === id ? { ...item, rect: { ...item.rect, ...rect } } : item))
  }

  const taskWindow = id => {
    const item = windows.find(candidate => candidate.id === id)
    if (!item) return
    if (activeRef.current === id && !item.minimized) minimizeWindow(id)
    else focusWindow(id)
  }

  const closeContextMenu = restoreFocus => {
    setContextMenu(null)
    if (restoreFocus) desktopRef.current?.focus()
  }

  const showContextMenu = event => {
    if (event.target.closest('.w98-window, .w98-desktop-icon, .w98-context-menu')) return
    event.preventDefault()
    const bounds = desktopMetrics(event.currentTarget)
    setContextMenu({
      x: Math.max(2, Math.min((event.clientX - bounds.left) / bounds.scale, bounds.width - 204)),
      y: Math.max(2, Math.min((event.clientY - bounds.top) / bounds.scale, bounds.height - 142)),
    })
  }

  const desktopKeyDown = event => {
    if (event.target !== event.currentTarget) return
    if (event.key === 'ContextMenu' || (event.key === 'F10' && event.shiftKey)) {
      event.preventDefault()
      setContextMenu({ x: 16, y: 16 })
    }
  }

  const startMarquee = event => {
    if (event.button !== 0 || !event.isPrimary || event.target.closest('button, a, input, textarea, select, .w98-window')) return
    const bounds = desktopMetrics(event.currentTarget)
    const x = (event.clientX - bounds.left) / bounds.scale
    const y = (event.clientY - bounds.top) / bounds.scale
    marqueeRef.current = { pointerId: event.pointerId, startX: x, startY: y, bounds }
    event.currentTarget.setPointerCapture(event.pointerId)
    setSelectedIcons([])
    setMarquee({ left: x, top: y, width: 0, height: 0 })
    event.preventDefault()
  }

  const moveMarquee = event => {
    const drag = marqueeRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const x = Math.max(0, Math.min(drag.bounds.width, (event.clientX - drag.bounds.left) / drag.bounds.scale))
    const y = Math.max(0, Math.min(drag.bounds.height, (event.clientY - drag.bounds.top) / drag.bounds.scale))
    const left = Math.min(drag.startX, x)
    const top = Math.min(drag.startY, y)
    const right = Math.max(drag.startX, x)
    const bottom = Math.max(drag.startY, y)
    setMarquee({ left, top, width: right - left, height: bottom - top })
    const icons = [...desktopRef.current.querySelectorAll('.w98-desktop-icon')]
    setSelectedIcons(icons.filter(icon => {
      const rect = icon.getBoundingClientRect()
      return rect.right >= drag.bounds.left + left * drag.bounds.scale && rect.left <= drag.bounds.left + right * drag.bounds.scale
        && rect.bottom >= drag.bounds.top + top * drag.bounds.scale && rect.top <= drag.bounds.top + bottom * drag.bounds.scale
    }).map(icon => icon.dataset.desktopPath))
    event.preventDefault()
  }

  const stopMarquee = event => {
    if (marqueeRef.current?.pointerId !== event.pointerId) return
    marqueeRef.current = null
    setMarquee(null)
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const viewWindows = windows.map(item => ({
    ...item,
    title: item.title ?? titles[item.id] ?? strings[appFor(item.pathname)?.key] ?? 'Folio',
    icon: item.icon ?? iconFor(item.pathname),
  }))

  // The browser tab shows the window in front.
  const activeTitle = viewWindows.find(item => item.id === activeId && !item.minimized)?.title
  useEffect(() => {
    document.title = activeTitle ? `${activeTitle} — Folio` : 'Folio'
  }, [activeTitle])

  return h('div', {
    className: 'w98-os',
    'data-w98-shell': '',
    'data-wallpaper': settings.wallpaper,
    style: { '--w98-user-desktop': settings.desktopColor, '--w98-user-navy': settings.accentColor },
  },
    h('div', { className: 'w98-desktop', 'aria-hidden': true }),
    h('main', {
      className: `w98-workspace${marquee ? ' w98-marquee-active' : ''}`,
      ref: desktopRef,
      'aria-label': 'Folio 98 desktop',
      tabIndex: 0,
      onContextMenu: showContextMenu,
      onKeyDown: desktopKeyDown,
      onPointerDown: startMarquee,
      onPointerMove: moveMarquee,
      onPointerUp: stopMarquee,
      onPointerCancel: stopMarquee,
    },
      h('div', { className: 'w98-desktop-icons', role: 'group', 'aria-label': 'Desktop icons' },
        iconOrder.map(item => {
          const title = item.shortcut ? item.title : strings[item.key]
          return h('button', {
            type: 'button',
            key: item.id ?? item.to,
            'data-desktop-path': item.to,
            'data-shortcut': item.shortcut ? 'true' : undefined,
            className: `w98-desktop-icon${selectedIcons.includes(item.to) ? ' w98-selected' : ''}`,
            'aria-label': `${title} desktop icon`,
            'aria-pressed': selectedIcons.includes(item.to),
            onClick: () => setSelectedIcons([item.to]),
            onDoubleClick: () => openDesktopItem(item),
            onKeyDown: event => {
              if (event.key === 'Enter') {
                event.preventDefault()
                openDesktopItem(item)
              }
            },
          },
            h('span', { className: 'w98-desktop-icon-art' }, h(MenuIcon, { name: item.icon }),
              item.shortcut && h('span', { className: 'w98-shortcut-arrow' })),
            h('span', { className: 'w98-desktop-icon-label' }, title))
        })),
      marquee && h('div', {
        className: 'w98-desktop-selection',
        'aria-hidden': true,
        style: { left: marquee.left, top: marquee.top, width: marquee.width, height: marquee.height },
      }),
      viewWindows.map(item => h(WindowFrame, {
        key: item.id,
        item,
        page: item.app ? accessoryPage(item) : null,
        ...callbacksFor(item.id),
        active: item.id === activeId && !item.minimized,
        zIndex: order.indexOf(item.id),
        desktopRef,
        strings,
        onFocus: focusWindow,
        onMinimize: minimizeWindow,
        onMaximize: toggleMaximize,
        onClose: closeWindow,
        onRect: updateRect,
      })),
      contextMenu && h(DesktopMenu, {
        ...contextMenu,
        strings,
        onArrange: () => setArrangement([...desktopItems].sort((a, b) => {
          const aTitle = a.shortcut ? a.title : strings[a.key]
          const bTitle = b.shortcut ? b.title : strings[b.key]
          return aTitle.localeCompare(bTitle, locale)
        }).map(item => item.id ?? item.to)),
        onLineUp: () => setArrangement(null),
        onRefresh: () => {
          setArrangement(null)
          setSelectedIcons([])
        },
        onProperties: () => openAccessory('control'),
        onClose: closeContextMenu,
      })),
    h(Taskbar, {
      windows: viewWindows,
      activeId,
      userName: session?.user?.name,
      onOpen: openDesktopItem,
      onTask: taskWindow,
      onFind: openSearch,
      onCloseAll: closeAll,
      onRun: () => openAccessory('run'),
      onLogOff: () => { closeAll(); void signOut() },
      onShutDown: () => setShutdownOpen(true),
      onDateTime: () => openAccessory('datetime'),
    }),
    !saverActive && !powerOff && h(ToastStack),
    shutdownOpen && h(ShutdownDialog, {
      onClose: () => setShutdownOpen(false),
      onConfirm: action => {
        setShutdownOpen(false)
        if (action === 'shutdown') {
          setSaverActive(false)
          setPowerOff(true)
          closeAll()
        } else {
          closeAll()
          openWindow('/')
        }
      },
    }),
    saverActive && !powerOff && h(FlyingWindows, { onExit: () => setSaverActive(false) }),
    powerOff && h(PowerOff, {
      onPowerOn: () => {
        setPowerOff(false)
        openWindow('/')
      },
    }))
}
