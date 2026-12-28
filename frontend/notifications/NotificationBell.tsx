import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Link } from 'react-router'
import { cx } from '../lib/utils.ts'
import { Button, Icon, IconButton } from '../ui/index.ts'
import { DesktopPushControl } from './DesktopPushControl.tsx'
import { NotificationRow } from './NotificationRow.tsx'
import { useNotifications } from './notifications.ts'

const INBOX_TABS = ['all', 'unread'] as const

/**
 * Top-bar notifications bell with numeric unread count badge and anchored inbox popover.
 * Only rendered for signed-in users holding the `notification.read` capability.
 */
export function NotificationBell() {
  const { status, notifications, unreadCount, canRead, canWrite, refresh, markRead, markAllRead, remove } = useNotifications()
  const [open, setOpen] = useState(false)
  const [filter, setFilter] = useState<'all' | 'unread'>('all')
  const triggerRef = useRef<HTMLButtonElement>(null)
  const panelRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  const visible = useMemo(
    () => (filter === 'unread' ? notifications.filter(item => !item.read) : notifications).slice(0, 12),
    [filter, notifications],
  )

  useLayoutEffect(() => {
    if (!open) return
    const place = () => {
      const btn = triggerRef.current
      const panel = panelRef.current
      if (!btn || !panel || !btn.isConnected) return
      const rect = btn.getBoundingClientRect()
      const width = panel.offsetWidth || 396
      const margin = 12
      const left = Math.max(margin, Math.min(rect.right - width, window.innerWidth - width - margin))
      panel.style.left = `${left}px`
      panel.style.top = `${rect.bottom + 8}px`
    }
    place()
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (panelRef.current?.contains(target) || triggerRef.current?.contains(target)) return
      setOpen(false)
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      setOpen(false)
      triggerRef.current?.focus()
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [open])

  if (!canRead) return null

  const badgeText = unreadCount > 99 ? '99+' : String(unreadCount)
  const label = unreadCount > 0 ? msg('Notifications ({unreadCount} unread)', { unreadCount }) : msg('Notifications')

  return (
    <>
      <span className="fl-icon-badge">
        <IconButton
          ref={triggerRef}
          icon="bell"
          label={label}
          size="sm"
          aria-haspopup="dialog"
          aria-expanded={open}
          onClick={() => {
            if (!open) refresh()
            setOpen(!open)
          }}
        />
        {unreadCount > 0 && <span className="fl-icon-badge__count" aria-hidden="true">{badgeText}</span>}
      </span>

      {open && createPortal(
        <div
          ref={panelRef}
          role="dialog"
          aria-labelledby={titleId}
          className="fl-notif-popover"
        >
          <div className="fl-notif-popover__head">
            <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
              <h2 id={titleId}>{msg('Notifications')}</h2>
              {unreadCount > 0 && (
                <span className="fl-badge fl-badge--accent" style={{ fontVariantNumeric: 'tabular-nums' }}>
                  {unreadCount} {msg('unread')}</span>
              )}
            </div>
            {canWrite && unreadCount > 0 && (
              <button
                type="button"
                className="fl-notif-popover__link-btn"
                onClick={() => void markAllRead()}
              >
                {msg('Mark all read')}</button>
            )}
          </div>

          <div className="fl-notif-popover__tabs" role="tablist" aria-label={msg('Filter notifications')}>
            {INBOX_TABS.map(tab => {
              const active = filter === tab
              return (
                <button
                  key={tab}
                  type="button"
                  role="tab"
                  aria-selected={active}
                  className={cx('fl-notif-tab', active && 'is-active')}
                  onClick={() => setFilter(tab)}
                >
                  <span>{tab === 'all' ? msg('All') : msg('Unread')}</span>
                  {tab === 'unread' && unreadCount > 0 && (
                    <span className="fl-notif-tab__count">{unreadCount}</span>
                  )}
                </button>
              )
            })}
          </div>

          <div className="fl-notif-popover__list">
            {status === 'loading' && notifications.length === 0 ? (
              <div style={{ display: 'grid', placeItems: 'center', padding: '32px 0' }}>
                <span className="fl-spinner" />
              </div>
            ) : status === 'failed' && notifications.length === 0 ? (
              <div className="fl-notif-popover__empty" role="alert">
                <Icon name="alert" size={20} className="fl-faint" />
                <strong>{msg('Could not load notifications')}</strong>
                <Button size="sm" onClick={refresh}>{msg('Try again')}</Button>
              </div>
            ) : visible.length === 0 ? (
              <div className="fl-notif-popover__empty">
                <Icon name="bell" size={20} className="fl-faint" />
                <strong>{filter === 'unread' ? msg('No unread notifications') : msg('You’re all caught up')}</strong>
                <span className="fl-muted fl-small">
                  {filter === 'unread'
                    ? msg('Everything in your inbox has been read.')
                    : msg('Mentions, comments, replies, and shared documents will appear here.')}
                </span>
              </div>
            ) : (
              <ul className="fl-notif-list">
                {visible.map(item => (
                  <NotificationRow
                    key={item.id}
                    item={item}
                    compact
                    canWrite={canWrite}
                    onMarkRead={markRead}
                    onDelete={remove}
                    onOpen={() => setOpen(false)}
                  />
                ))}
              </ul>
            )}
          </div>

          <div className="fl-notif-popover__foot">
            <DesktopPushControl variant="footer" />
            <Link
              to="/notifications"
              className="fl-notif-popover__view-all"
              onClick={() => setOpen(false)}
            >
              <span>{msg('View all')}</span>
              <Icon name="chevronRight" size={14} />
            </Link>
          </div>
        </div>,
        document.body,
      )}
    </>
  )
}
