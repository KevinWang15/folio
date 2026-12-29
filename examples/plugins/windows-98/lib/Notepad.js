import React, { useCallback, useEffect, useRef, useState } from 'react'
import { usePluginStorage } from '@folio/host'
import { RUN_COMMANDS } from './window-layout.js'

const h = React.createElement
const NOTE_KEY = 'notepad'
const DEFAULT_NOTE = `Welcome to Folio 98.

Double-click an icon on the desktop to open it.
Pages open in windows: drag a title bar to move one,
drag the bottom-right corner to resize it, and use
the taskbar to switch between them.

Pages you pin in Folio show up here as shortcuts.

Start > Run opens programs by name:
${Object.entries(RUN_COMMANDS).map(([name, what]) => `  ${name.padEnd(11)}${what}`).join('\n')}
It also opens Folio addresses, such as /settings.

This note is kept in this browser.`

export function Notepad({ ctx, onClose }) {
  const editorRef = useRef(null)
  const findRef = useRef(null)
  const [stored, , loaded] = usePluginStorage(ctx, NOTE_KEY, DEFAULT_NOTE)
  // What is typed here; until then the window shows the saved note.
  const [draft, setDraft] = useState(null)
  const text = draft ?? stored
  const [saved, setSaved] = useState(true)
  const [openMenu, setOpenMenu] = useState(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [about, setAbout] = useState(false)

  const edit = value => {
    setDraft(value)
    setSaved(false)
  }

  const save = useCallback(() => {
    void ctx.storage.set(NOTE_KEY, text)
    setSaved(true)
  }, [ctx, text])

  // Saves a moment after typing stops, and when the window closes before that.
  useEffect(() => {
    if (saved) return undefined
    const timer = window.setTimeout(save, 350)
    return () => window.clearTimeout(timer)
  }, [save, saved])
  const unsaved = useRef(null)
  useEffect(() => { unsaved.current = saved ? null : text })
  useEffect(() => () => {
    if (unsaved.current !== null) void ctx.storage.set(NOTE_KEY, unsaved.current)
  }, [ctx])

  useEffect(() => {
    if (findOpen) findRef.current?.focus()
  }, [findOpen])

  const selectAll = () => {
    editorRef.current?.focus()
    editorRef.current?.select()
  }

  const insertTime = () => {
    const editor = editorRef.current
    const start = editor.selectionStart
    const stamp = new Date().toLocaleString()
    edit(`${text.slice(0, start)}${stamp}${text.slice(editor.selectionEnd)}`)
    requestAnimationFrame(() => {
      editor.focus()
      editor.setSelectionRange(start + stamp.length, start + stamp.length)
    })
  }

  const findNext = () => {
    const editor = editorRef.current
    if (!editor || !findText) return
    const source = editor.value.toLowerCase()
    const query = findText.toLowerCase()
    let index = source.indexOf(query, editor.selectionEnd)
    if (index < 0) index = source.indexOf(query)
    if (index >= 0) {
      editor.focus()
      editor.setSelectionRange(index, index + findText.length)
    }
  }

  if (!loaded) return null

  const menu = (label, items) => h('div', { className: 'w98-notepad-menu', key: label },
    h('button', {
      type: 'button',
      className: 'w98-notepad-menu-button',
      role: 'menuitem',
      'aria-haspopup': 'menu',
      'aria-expanded': openMenu === label,
      onClick: () => setOpenMenu(current => current === label ? null : label),
    }, label),
    openMenu === label && h('div', { className: 'w98-notepad-menu-list', role: 'menu' },
      items.map(item => h('button', {
        type: 'button',
        className: 'w98-notepad-menu-item',
        role: 'menuitem',
        key: item.label,
        onClick: () => {
          setOpenMenu(null)
          item.action()
        },
      },
      h('span', null, item.label),
      item.shortcut && h('span', { className: 'w98-notepad-shortcut' }, item.shortcut)))))

  return h('div', {
    className: 'w98-notepad',
    onPointerDown: event => {
      if (!event.target.closest('.w98-notepad-menu')) setOpenMenu(null)
    },
    onKeyDown: event => {
      if (event.key === 'Escape') {
        setOpenMenu(null)
        setFindOpen(false)
        setAbout(false)
      }
    },
  },
  h('div', { className: 'w98-notepad-menus', role: 'menubar', 'aria-label': 'Notepad menu bar' },
    menu('File', [
      { label: 'New', action: () => { edit(''); editorRef.current?.focus() } },
      { label: 'Save', shortcut: 'Ctrl+S', action: save },
      { label: 'Exit', action: onClose },
    ]),
    menu('Edit', [
      { label: 'Select All', shortcut: 'Ctrl+A', action: selectAll },
      { label: 'Time/Date', shortcut: 'F5', action: insertTime },
    ]),
    menu('Search', [
      { label: 'Find...', shortcut: 'Ctrl+F', action: () => setFindOpen(true) },
    ]),
    menu('Help', [
      { label: 'About Notepad', action: () => setAbout(true) },
    ])),
  findOpen && h('div', { className: 'w98-notepad-find', role: 'search' },
    h('input', {
      ref: findRef,
      type: 'text',
      value: findText,
      'aria-label': 'Find text',
      onChange: event => setFindText(event.target.value),
      onKeyDown: event => {
        if (event.key === 'Enter') findNext()
      },
    }),
    h('button', { type: 'button', onClick: findNext }, 'Find Next'),
    h('button', { type: 'button', 'aria-label': 'Close find', onClick: () => setFindOpen(false) }, '×')),
  h('textarea', {
    ref: editorRef,
    className: 'w98-notepad-text',
    'aria-label': 'Notepad document',
    value: text,
    onChange: event => edit(event.target.value),
    onKeyDown: event => {
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 's') {
        event.preventDefault()
        save()
      } else if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'f') {
        event.preventDefault()
        setFindOpen(true)
      } else if (event.key === 'F5') {
        event.preventDefault()
        insertTime()
      }
    },
    spellCheck: false,
  }),
  about && h('div', { className: 'w98-notepad-about', role: 'dialog', 'aria-label': 'About Notepad' },
    h('strong', null, 'Notepad'),
    h('p', null, 'Folio 98 Notepad\nNotes stay in this browser.'),
    h('button', { type: 'button', onClick: () => setAbout(false) }, 'OK')))
}
