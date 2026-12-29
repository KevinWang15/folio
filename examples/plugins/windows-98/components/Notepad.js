import React, { useCallback, useEffect, useRef, useState } from 'react'

const h = React.createElement
const NOTE_KEY = 'folio-98:notepad'
const DEFAULT_NOTE = `Welcome to Folio 98.

Double-click an icon on the desktop to open it.
Pages open in windows: drag a title bar to move one,
drag the bottom-right corner to resize it, and use
the taskbar to switch between them.

Pages you pin in Folio show up here as shortcuts.
Right-click the desktop and choose Refresh after
pinning or unpinning one.

Start > Run opens programs by name:
  notepad    this note
  mspaint    Paint
  explorer   your spaces as folders
  control    desktop colors and the screen saver
  winver     about this computer
It also opens Folio addresses, such as /settings.

This note is kept in this browser.`

export function Notepad({ onClose }) {
  const editorRef = useRef(null)
  const findRef = useRef(null)
  const [text, setText] = useState(() => {
    try { return localStorage.getItem(NOTE_KEY) ?? DEFAULT_NOTE } catch { return DEFAULT_NOTE }
  })
  const [saved, setSaved] = useState(true)
  const [openMenu, setOpenMenu] = useState(null)
  const [findOpen, setFindOpen] = useState(false)
  const [findText, setFindText] = useState('')
  const [about, setAbout] = useState(false)

  const save = useCallback(() => {
    try { localStorage.setItem(NOTE_KEY, text) } catch { /* storage may be off */ }
    setSaved(true)
  }, [text])

  // Saves a moment after typing stops.
  useEffect(() => {
    if (saved) return undefined
    const timer = window.setTimeout(save, 350)
    return () => window.clearTimeout(timer)
  }, [save, saved])

  useEffect(() => {
    if (findOpen) findRef.current?.focus()
  }, [findOpen])

  const selectAll = () => {
    editorRef.current?.focus()
    editorRef.current?.select()
  }

  const insertTime = () => {
    const editor = editorRef.current
    if (!editor) return
    const start = editor.selectionStart
    const stamp = new Date().toLocaleString()
    setText(`${text.slice(0, start)}${stamp}${text.slice(editor.selectionEnd)}`)
    setSaved(false)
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
      { label: 'New', shortcut: 'Ctrl+N', action: () => { setText(''); setSaved(false); editorRef.current?.focus() } },
      { label: 'Save', shortcut: 'Ctrl+S', action: save },
      { label: 'Exit', action: () => onClose?.() },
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
    onChange: event => { setText(event.target.value); setSaved(false) },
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
