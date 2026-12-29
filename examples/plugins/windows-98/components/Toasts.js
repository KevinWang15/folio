import React, { useEffect, useState } from 'react'

const h = React.createElement
const listeners = new Set()
const timers = new Map()
let notices = []
let nextId = 1

function emit() {
  for (const listener of listeners) listener(notices)
}

const HEADINGS = { error: 'Error', warning: 'Warning', success: 'Information', info: 'Information' }
const BUTTONS = { error: 'Alright', warning: 'OK', success: 'OK', info: 'Accept' }

// A Folio notice ({ message, tone }) as a message box.
export function showToast(notice) {
  const id = nextId++
  const tone = Object.hasOwn(HEADINGS, notice.tone) ? notice.tone : 'info'
  const item = { id, tone, message: String(notice.message ?? '') }
  const discarded = [...notices, item].slice(0, -3)
  notices = [...notices, item].slice(-3)
  for (const old of discarded) {
    clearTimeout(timers.get(old.id))
    timers.delete(old.id)
  }
  timers.set(id, window.setTimeout(() => dismissToast(id), 12000))
  emit()
}

export function dismissToast(id) {
  clearTimeout(timers.get(id))
  timers.delete(id)
  notices = notices.filter(notice => notice.id !== id)
  emit()
}

export function clearToasts() {
  for (const timer of timers.values()) clearTimeout(timer)
  timers.clear()
  notices = []
  emit()
}

function Toast({ notice }) {
  const heading = HEADINGS[notice.tone]
  const button = BUTTONS[notice.tone]
  const titleId = `w98-toast-title-${notice.id}`
  const messageId = `w98-toast-message-${notice.id}`
  return h('div', {
    className: 'w98-toast',
    'data-tone': notice.tone,
    role: 'alertdialog',
    'aria-modal': 'false',
    'aria-labelledby': titleId,
    'aria-describedby': messageId,
  },
  h('header', { className: 'w98-toast-titlebar' },
    h('strong', { id: titleId }, heading),
    h('button', { type: 'button', 'aria-label': `Close ${heading}`, onClick: () => dismissToast(notice.id) }, '×')),
  h('div', { className: 'w98-toast-body' },
    h('span', { className: 'w98-toast-icon', 'aria-hidden': true }),
    h('div', { className: 'w98-toast-message', id: messageId },
      h('p', null, notice.message))),
  h('div', { className: 'w98-toast-actions' },
    h('button', { type: 'button', className: 'w98-default-button', onClick: () => dismissToast(notice.id) }, button)))
}

export function ToastStack() {
  const [items, setItems] = useState(notices)
  useEffect(() => {
    listeners.add(setItems)
    return () => {
      listeners.delete(setItems)
      clearToasts()
    }
  }, [])
  return h('div', { className: 'w98-toasts', 'aria-label': 'Notifications' },
    items.map(notice => h(Toast, { key: notice.id, notice })))
}
