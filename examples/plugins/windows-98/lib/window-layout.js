import { paths } from '@folio/host'
import { APP_ITEMS } from './Taskbar.js'

// The program windows: a title, or `titleKey` for a title in STRINGS, an icon and a starting size. Resizable
// ones can also be minimized and maximized.
export const ACCESSORIES = {
  run: { title: 'Run', icon: 'run', width: 390, height: 195 },
  error: { title: 'Run', icon: 'error', width: 480, height: 215 },
  winver: { title: 'About Folio 98', icon: 'winver', width: 470, height: 440 },
  explorer: { titleKey: 'spaces', icon: 'folder', width: 560, height: 400, resizable: true },
  notepad: { title: 'readme.txt - Notepad', icon: 'notepad', width: 650, height: 470, resizable: true },
  mspaint: { title: 'untitled - Paint', icon: 'paint', width: 860, height: 650, resizable: true },
  control: { title: 'Desktop Properties', icon: 'control', width: 490, height: 620 },
  datetime: { title: 'Date/Time Properties', icon: 'datetime', width: 580, height: 450 },
}

/** The programs Run opens by name, and what each is, as Notepad's readme lists them. */
export const RUN_COMMANDS = {
  notepad: 'this note',
  mspaint: 'Paint',
  explorer: 'your spaces as folders',
  control: 'desktop colors and the screen saver',
  winver: 'about this computer',
}

function windowNumber(id) {
  return Number(id.split('-').pop()) || 1
}

export function accessoryRect(id, bounds, requestedWidth, requestedHeight) {
  const number = windowNumber(id)
  const width = Math.min(requestedWidth, bounds.width - 12)
  const height = Math.min(requestedHeight, bounds.height - 12)
  return {
    x: Math.max(6, (bounds.width - width) / 2 + (number % 5) * 8 - 16),
    y: Math.max(6, (bounds.height - height) / 2 + (number % 4) * 7 - 12),
    width,
    height,
  }
}

/** A window's place, from an app path or a location. */
export function locationFor(target) {
  const { pathname, search, hash } = typeof target === 'string' ? new URL(target, 'https://windows-98.local') : target
  return { pathname, search, hash }
}

function largeDisplayScale() {
  return window.matchMedia('(min-width: 1600px) and (min-height: 900px)').matches ? 1.5 : 1
}

export function desktopMetrics(element) {
  const rect = element.getBoundingClientRect()
  return {
    left: rect.left,
    top: rect.top,
    width: element.clientWidth,
    height: element.clientHeight,
    scale: rect.width / element.clientWidth || 1,
  }
}

export function firstRect() {
  const scale = largeDisplayScale()
  const viewportWidth = window.innerWidth / scale
  const viewportHeight = window.innerHeight / scale
  const width = Math.min(1000, Math.max(300, viewportWidth - 160))
  const height = Math.min(680, Math.max(260, viewportHeight - 120))
  return {
    x: Math.max(8, Math.min(120, viewportWidth - width - 12)),
    y: 24,
    width,
    height,
  }
}

export function cascadedRect(id, bounds) {
  const offset = (windowNumber(id) - 2) % 7
  const width = Math.min(980, Math.max(300, bounds.width - 150))
  const height = Math.min(660, Math.max(250, bounds.height - 100))
  return {
    x: Math.max(6, Math.min(130 + offset * 28, bounds.width - width - 12)),
    y: Math.max(6, Math.min(42 + offset * 26, bounds.height - height - 12)),
    width,
    height,
  }
}

export function appFor(pathname) {
  return APP_ITEMS.find(item => !item.accessory && (item.to === '/' ? pathname === '/' : pathname === item.to || pathname.startsWith(`${item.to}/`))) ?? null
}

export function iconFor(pathname) {
  if (pathname.startsWith('/docs/')) return 'document'
  if (pathname.startsWith('/spaces/')) return 'folder'
  if (pathname.startsWith('/admin')) return 'settings'
  return appFor(pathname)?.icon ?? 'document'
}

/** Pages pinned to Folio's sidebar, as desktop shortcuts. */
export function shortcutsFor(pins) {
  return pins.map(pin => ({ id: `pin-${pin.id}`, to: paths.doc(pin.id), title: pin.title, icon: 'document', shortcut: true }))
}
