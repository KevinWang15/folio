import React, { useEffect, useRef } from 'react'
import { useLocation, useNavigate } from 'react-router'
import { paths, useLocale, useSession } from '@folio/host'
import { Terminal as XTerm } from '../vendor/xterm.js'
import { FitAddon } from '../vendor/addon-fit.js'
import { ConsoleDriver } from './console.js'
import { attachClipboard } from './clipboard.js'
import { theme } from './ansi.js'
import { NOTICE, useTerminalShowing } from './presence.js'
import { editInVim } from './vim.js'

const h = React.createElement
const PALETTE_KEY = 'folio-linux:palette'
const font = '"JetBrains Mono", monospace'
const url = loc => loc.pathname + loc.search + loc.hash

function storedPalette() {
  try {
    const choice = localStorage.getItem(PALETTE_KEY)
    if (['default', 'gray', 'amber', 'green'].includes(choice)) return choice
  } catch { /* storage may be off */ }
  return 'default'
}

function sizeOf(node) {
  // Aim for a usable 80-column display and at least 26 rows on laptops.
  const { clientWidth: w, clientHeight: h } = node
  return Math.max(13, Math.min(21, Math.floor(Math.min(w / 65, h / 39))))
}

/** The whole app as a terminal: Folio's frame is replaced by this (hooks/shell.js). */
export function Terminal({ ctx }) {
  useTerminalShowing()
  const root = useRef(null), mount = useRef(null), driver = useRef(null)
  const latest = useRef(null), ownRoute = useRef(null)
  const { session, loading, signOut } = useSession()
  const locale = useLocale()
  const location = useLocation()
  const navigate = useNavigate()
  // A new terminal starts for each account: scrollback, history and the RAM disk go with the old one.
  const identity = loading ? null : session?.user?.username ?? 'guest'
  useEffect(() => {
    latest.current = { session, locale, navigate, location, signOut, version: ctx.plugin.version }
  })

  useEffect(() => {
    if (ownRoute.current !== url(location)) driver.current?.location(location)
    ownRoute.current = null
  }, [location])

  useEffect(() => {
    // On account changes also dispose of scrollback, command history and the RAM disk.
    if (identity === null) return
    let disposed = false, cleanup
    const node = mount.current, shell = root.current
    async function open() {
      const palette = storedPalette()
      shell.style.backgroundColor = theme(palette).background
      await document.fonts.load('16px ' + font, 'guest@folio').catch(() => {})
      if (disposed) return
      const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches
      const term = new XTerm({
        theme: theme(palette), fontFamily: font, fontSize: sizeOf(node),
        fontWeight: 'normal', fontWeightBold: 'normal', lineHeight: 1.12,
        cursorStyle: 'block', cursorBlink: !reduced, cursorInactiveStyle: 'block',
        scrollback: 5000, scrollOnUserInput: true, allowTransparency: false,
        disableStdin: false, linkHandler: null, altClickMovesCursor: false,
      })
      const fit = new FitAddon()
      term.loadAddon(fit)
      term.open(node)
      const viewport = window.visualViewport
      const resize = () => {
        if (viewport && viewport.scale === 1) {
          shell.style.top = viewport.offsetTop + 'px'
          shell.style.height = viewport.height + 'px'
        }
        const size = sizeOf(node)
        if (term.options.fontSize !== size) term.options.fontSize = size
        fit.fit()
      }
      resize()
      const observer = new ResizeObserver(resize)
      observer.observe(node)
      viewport?.addEventListener('resize', resize)
      viewport?.addEventListener('scroll', resize)
      term.textarea.setAttribute('aria-label', 'Bash command')
      term.textarea.setAttribute('enterkeyhint', 'go')
      term.textarea.setAttribute('autocapitalize', 'off')
      const con = new ConsoleDriver(term, {
        reduceMotion: reduced,
        data: () => latest.current,
        login() {
          const { pathname, search } = latest.current.location
          latest.current.navigate(paths.signIn(pathname + search))
        },
        logout: () => latest.current.signOut(),
        edit: target => editInVim({ ...target, root: shell, assets: ctx.assets }),
        navigate(path) {
          if (path === url(latest.current.location) || ownRoute.current === path) return
          ownRoute.current = path
          latest.current.navigate(path)
        },
        palette(name) {
          if (shell.dataset.palette === name) return
          const colors = theme(name)
          term.options.theme = colors
          shell.style.backgroundColor = colors.background
          shell.dataset.palette = name
          try { localStorage.setItem(PALETTE_KEY, name) } catch { /* storage may be off */ }
        },
      }, palette)
      driver.current = con
      const unsubscribe = ctx.events.on(NOTICE, text => con.notice(text))
      const clipboard = attachClipboard(term, text => con.notice(text))
      const focus = () => term.focus()
      shell.addEventListener('click', focus)
      term.attachCustomKeyEventHandler(event => {
        if (event.type !== 'keydown' || event.isComposing) return true
        if (clipboard.handles(event)) return false
        const key = event.key.toLowerCase()
        if (event.ctrlKey && !event.shiftKey && (key === 'r' || key === 'd')) {
          event.preventDefault()
          con.input(key === 'r' ? '\x12' : '\x04')
          return false
        }
        if ((event.ctrlKey || event.metaKey) && (key === 'k' || key === 'l')) {
          event.preventDefault()
          con.input(key === 'k' ? '\x0b' : '\x0c')
          return false
        }
        if (/^F(1|2|3|4|5|10)$/.test(event.key)) event.preventDefault()
        return true
      })
      term.focus()
      con.boot(latest.current.location)
      cleanup = () => {
        unsubscribe()
        clipboard.dispose()
        observer.disconnect()
        viewport?.removeEventListener('resize', resize)
        viewport?.removeEventListener('scroll', resize)
        shell.removeEventListener('click', focus)
        con.dispose()
        term.dispose()
        driver.current = null
      }
    }
    open()
    return () => {
      disposed = true
      cleanup?.()
    }
  }, [ctx, identity])

  const preventFileDrop = event => {
    if (event.dataTransfer.types.includes('Files')) event.preventDefault()
  }
  return h('main', {
    className: 'lt-console', ref: root, 'aria-label': 'Folio Linux terminal',
    onDragOver: preventFileDrop, onDrop: preventFileDrop,
  }, h('div', { className: 'lt-terminal', ref: mount }))
}
