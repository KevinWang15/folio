import React, { Suspense, useEffect, useRef } from 'react'
import { PageView } from '@folio/host'
import { MenuIcon } from './Taskbar.js'
import { desktopMetrics } from './window-layout.js'

const h = React.createElement

// A page that fails to draw shows a message in its window instead of taking the desktop down.
class WindowErrorBoundary extends React.Component {
  constructor(props) {
    super(props)
    this.state = { failed: false }
  }

  static getDerivedStateFromError() {
    return { failed: true }
  }

  componentDidUpdate(previous) {
    if (this.state.failed && previous.resetKey !== this.props.resetKey) this.setState({ failed: false })
  }

  render() {
    return this.state.failed ? this.props.fallback : this.props.children
  }
}

export function WindowFrame({ item, page, onTitle, onNavigate, active, zIndex, desktopRef, strings, onFocus, onMinimize, onMaximize, onClose, onRect }) {
  const dragRef = useRef(null)
  const resizeRef = useRef(null)
  const contentRef = useRef(null)

  useEffect(() => {
    contentRef.current?.scrollTo(0, 0)
  }, [item.pathname])

  const startDrag = event => {
    if (event.button !== 0 || item.maximized || event.target.closest('button')) return
    dragRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      x: item.rect.x,
      y: item.rect.y,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const moveDrag = event => {
    const drag = dragRef.current
    if (!drag || drag.pointerId !== event.pointerId) return
    const bounds = desktopMetrics(desktopRef.current)
    onRect(item.id, {
      x: Math.max(0, Math.min(bounds.width - 120, drag.x + (event.clientX - drag.startX) / bounds.scale)),
      y: Math.max(0, Math.min(bounds.height - 28, drag.y + (event.clientY - drag.startY) / bounds.scale)),
    })
  }

  const stopDrag = event => {
    if (dragRef.current?.pointerId !== event.pointerId) return
    dragRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const startResize = event => {
    if (event.button !== 0 || item.maximized) return
    event.stopPropagation()
    resizeRef.current = {
      pointerId: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      width: item.rect.width,
      height: item.rect.height,
    }
    event.currentTarget.setPointerCapture(event.pointerId)
    event.preventDefault()
  }

  const moveResize = event => {
    const resize = resizeRef.current
    if (!resize || resize.pointerId !== event.pointerId) return
    const bounds = desktopMetrics(desktopRef.current)
    const minWidth = Math.min(360, bounds.width - item.rect.x)
    const minHeight = Math.min(260, bounds.height - item.rect.y)
    onRect(item.id, {
      width: Math.max(minWidth, Math.min(bounds.width - item.rect.x, resize.width + (event.clientX - resize.startX) / bounds.scale)),
      height: Math.max(minHeight, Math.min(bounds.height - item.rect.y, resize.height + (event.clientY - resize.startY) / bounds.scale)),
    })
  }

  const stopResize = event => {
    if (resizeRef.current?.pointerId !== event.pointerId) return
    resizeRef.current = null
    if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
  }

  const style = item.minimized ? { display: 'none' } : {
    left: item.rect.x,
    top: item.rect.y,
    width: item.rect.width,
    height: item.rect.height,
    zIndex: 10 + zIndex,
  }

  return h('section', {
    className: `w98-window${item.maximized ? ' w98-maximized' : ''}${active ? ' w98-active-window' : ''}`,
    'data-window-id': item.id,
    'data-path': item.pathname,
    'data-app': item.app || 'route',
    role: 'group',
    'aria-label': item.title,
    style,
    onPointerDownCapture: () => onFocus(item.id),
  },
    h('header', {
      className: 'w98-window-titlebar',
      onPointerDown: startDrag,
      onPointerMove: moveDrag,
      onPointerUp: stopDrag,
      onPointerCancel: stopDrag,
      onDoubleClick: event => {
        if (!item.fixed && !event.target.closest('button')) onMaximize(item.id)
      },
    },
      h('div', { className: 'w98-window-title' },
        h(MenuIcon, { name: item.icon }),
        h('strong', null, item.title)),
      h('div', { className: 'w98-window-buttons' },
        !item.fixed && h('button', { type: 'button', 'aria-label': `${strings.minimize} ${item.title}`, title: strings.minimize, onClick: () => onMinimize(item.id) }, '_'),
        !item.fixed && h('button', { type: 'button', 'aria-label': `${item.maximized ? strings.restore : strings.maximize} ${item.title}`, title: item.maximized ? strings.restore : strings.maximize, onClick: () => onMaximize(item.id) }, item.maximized ? '❐' : '□'),
        h('button', { type: 'button', 'aria-label': `${strings.close} ${item.title}`, title: strings.close, onClick: () => onClose(item.id) }, '×'))),
    h('div', {
      className: `w98-window-content${item.app ? ' w98-accessory-content' : ''}`,
      ref: contentRef,
      tabIndex: -1,
    },
      h(WindowErrorBoundary, { resetKey: `${item.pathname}${item.search}`, fallback: h('p', { className: 'w98-page-error' }, strings.pageError) },
        h(Suspense, { fallback: h('p', { className: 'w98-page-loading', role: 'status' }, strings.loading) },
          page ?? h('div', { className: 'w98-page', 'data-w98-main': '' }, h(PageView, { location: item, onNavigate, onTitle }))))),
    !item.fixed && h('footer', { className: 'w98-window-status' },
      h('span', null, strings.ready),
      h('span', { title: `${item.pathname}${item.search}${item.hash}` }, `${item.pathname}${item.search}`)),
    !item.fixed && !item.maximized && h('div', {
      className: 'w98-resize-handle',
      'aria-hidden': true,
      onPointerDown: startResize,
      onPointerMove: moveResize,
      onPointerUp: stopResize,
      onPointerCancel: stopResize,
    }))
}
