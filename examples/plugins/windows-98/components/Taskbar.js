import React, { useEffect, useRef, useState } from 'react'
import { useLocale } from '@folio/host'

const h = React.createElement

export const STRINGS = {
  en: {
    start: 'Start',
    startMenu: 'Start menu',
    home: 'My Documents',
    spaces: 'My Spaces',
    ask: 'Ask AI',
    notifications: 'Inbox',
    trash: 'Recycle Bin',
    settings: 'Settings',
    help: 'Help',
    plugins: 'Plug & Play',
    find: 'Find...',
    run: 'Run...',
    logOff: 'Log Off {name}...',
    shutDown: 'Shut Down...',
    closeAll: 'Close all windows',
    openWindows: 'Open windows',
    minimize: 'Minimize',
    maximize: 'Maximize',
    restore: 'Restore down',
    close: 'Close',
    ready: 'Ready',
    loading: 'Loading...',
    pageError: 'This page couldn’t be shown.',
    desktopMenu: 'Desktop menu',
    arrangeIcons: 'Arrange Icons',
    lineUpIcons: 'Line up Icons',
    refresh: 'Refresh',
    desktopProperties: 'Properties',
  },
  zh: {
    start: '开始',
    startMenu: '开始菜单',
    home: '我的文档',
    spaces: '我的空间',
    ask: '问 AI',
    notifications: '收件箱',
    trash: '回收站',
    settings: '设置',
    help: '帮助',
    plugins: '即插即用',
    find: '查找...',
    run: '运行...',
    logOff: '注销 {name}...',
    shutDown: '关闭系统...',
    closeAll: '关闭所有窗口',
    openWindows: '打开的窗口',
    minimize: '最小化',
    maximize: '最大化',
    restore: '还原',
    close: '关闭',
    ready: '就绪',
    loading: '正在加载...',
    pageError: '无法显示此页面。',
    desktopMenu: '桌面菜单',
    arrangeIcons: '排列图标',
    lineUpIcons: '对齐图标',
    refresh: '刷新',
    desktopProperties: '属性',
  },
  ja: {
    start: 'スタート',
    startMenu: 'スタート メニュー',
    home: 'マイ ドキュメント',
    spaces: 'マイ スペース',
    ask: 'AI に質問',
    notifications: '受信トレイ',
    trash: 'ごみ箱',
    settings: '設定',
    help: 'ヘルプ',
    plugins: 'プラグ アンド プレイ',
    find: '検索...',
    run: 'ファイル名を指定して実行...',
    logOff: '{name} のログオフ...',
    shutDown: 'Windows の終了...',
    closeAll: 'すべてのウィンドウを閉じる',
    openWindows: '開いているウィンドウ',
    minimize: '最小化',
    maximize: '最大化',
    restore: '元のサイズに戻す',
    close: '閉じる',
    ready: 'レディ',
    loading: '読み込んでいます...',
    pageError: 'このページを表示できませんでした。',
    desktopMenu: 'デスクトップ メニュー',
    arrangeIcons: 'アイコンの整列',
    lineUpIcons: 'アイコンを等間隔に整列',
    refresh: '最新の情報に更新',
    desktopProperties: 'プロパティ',
  },
}

/** Folio's interface language as one of STRINGS' keys. */
export const languageOf = locale => locale.startsWith('zh') ? 'zh' : locale.startsWith('ja') ? 'ja' : 'en'

// Folio's main places. My Spaces is a folder window rather than a page; the rest open their page.
export const APP_ITEMS = [
  { to: '/', key: 'home', icon: 'home' },
  { to: '/__w98/explorer', accessory: 'explorer', key: 'spaces', icon: 'folder' },
  { to: '/ask', key: 'ask', icon: 'ask' },
  { to: '/notifications', key: 'notifications', icon: 'announcements' },
  { to: '/trash', key: 'trash', icon: 'trash' },
  { to: '/settings', key: 'settings', icon: 'settings' },
  { to: '/help', key: 'help', icon: 'help' },
  { to: '/plugins', key: 'plugins', icon: 'plugins' },
]

export function WindowsMark({ className = '' }) {
  return h('span', { className: `w98-windows-mark ${className}`, 'aria-hidden': true },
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
  const strings = STRINGS[languageOf(locale)]
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(() => new Date())
  const rootRef = useRef(null)
  const startRef = useRef(null)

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

  const openItem = item => {
    setOpen(false)
    onOpen(item)
  }

  const find = () => {
    setOpen(false)
    onFind()
  }

  const logOff = () => {
    setOpen(false)
    onLogOff()
  }

  const closeAll = () => {
    setOpen(false)
    onCloseAll()
  }

  const run = () => {
    setOpen(false)
    onRun()
  }

  const shutDown = () => {
    setOpen(false)
    onShutDown()
  }

  const time = new Intl.DateTimeFormat(locale, { hour: 'numeric', minute: '2-digit' }).format(now)

  return h('div', { className: 'w98-taskbar', ref: rootRef },
    open && h('div', { className: 'w98-start-menu', id: 'w98-start-menu', role: 'menu', 'aria-label': strings.startMenu },
      h('div', { className: 'w98-start-brand', 'aria-hidden': true },
        h('span', null, 'Folio'), h('strong', null, '98')),
      h('div', { className: 'w98-start-items' },
        APP_ITEMS.map((item, index) => h(React.Fragment, { key: item.to },
          index === APP_ITEMS.length - 1 && h('div', { className: 'w98-menu-separator', role: 'separator' }),
          h('button', {
            type: 'button',
            role: 'menuitem',
            className: 'w98-start-item',
            onClick: () => openItem(item),
          },
            h(MenuIcon, { name: item.icon }),
            h('span', null, strings[item.key])))),
        h('div', { className: 'w98-menu-separator', role: 'separator' }),
        h('button', { type: 'button', role: 'menuitem', className: 'w98-start-item', onClick: find },
          h(MenuIcon, { name: 'search' }), h('span', null, strings.find)),
        h('button', { type: 'button', role: 'menuitem', className: 'w98-start-item', onClick: run },
          h(MenuIcon, { name: 'run' }), h('span', null, strings.run)),
        h('button', { type: 'button', role: 'menuitem', className: 'w98-start-item', onClick: closeAll, disabled: windows.length === 0 },
          h(MenuIcon, { name: 'close' }), h('span', null, strings.closeAll)),
        h('div', { className: 'w98-menu-separator', role: 'separator' }),
        userName && h('button', { type: 'button', role: 'menuitem', className: 'w98-start-item', onClick: logOff },
          h(MenuIcon, { name: 'logoff' }), h('span', null, strings.logOff.replace('{name}', userName))),
        h('button', { type: 'button', role: 'menuitem', className: 'w98-start-item', onClick: shutDown },
          h(MenuIcon, { name: 'shutdown' }), h('span', null, strings.shutDown)))),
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
        const action = item.minimized ? 'Restore' : active ? 'Minimize' : 'Focus'
        return h('button', {
          type: 'button',
          key: item.id,
          'data-task-id': item.id,
          className: `w98-task-button${active ? ' w98-active' : ''}`,
          'aria-label': `${action} ${item.title} from taskbar`,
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
