import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import {
  COMMENT_NOTIFICATION_KINDS,
  MENTION_NOTIFICATION_KINDS,
  SHARE_NOTIFICATION_KINDS,
  type NotificationCategory,
} from '#shared/notifications.ts'
import { cx } from '../lib/utils.ts'
import { DesktopPushControl } from '../notifications/DesktopPushControl.tsx'
import { NotificationRow } from '../notifications/NotificationRow.tsx'
import { useNotifications } from '../notifications/notifications.ts'
import { Alert, Button, EmptyState, LoadingStatus } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

const STATUS_TABS = ['all', 'unread'] as const
const CATEGORY_TABS: readonly { id: NotificationCategory; label: string }[] = [
  { id: 'all', get label() { return msg('All types') } },
  { id: 'mentions', get label() { return msg('Mentions') } },
  { id: 'comments', get label() { return msg('Comments & Replies') } },
  { id: 'shares', get label() { return msg('Shares') } },
]

export function NotificationsPage() {
  const navigate = useNavigate()
  const { status, error, notifications, unreadCount, canWrite, refresh, markRead, markAllRead, remove, removeMany } = useNotifications()
  const [tab, setTab] = useState<'all' | 'unread'>('all')
  const [category, setCategory] = useState<NotificationCategory>('all')
  const [rawSelected, setRawSelected] = useState<ReadonlySet<string>>(() => new Set())
  const [deletingBatch, setDeletingBatch] = useState(false)
  const lastClickedIdRef = useRef<string | null>(null)

  const pageTitle = msg('Notifications · Folio')
  useEffect(() => { document.title = pageTitle }, [pageTitle])

  const filtered = useMemo(() => {
    return notifications.filter(item => {
      if (tab === 'unread' && item.read) return false
      if (category === 'mentions') return MENTION_NOTIFICATION_KINDS.includes(item.kind)
      if (category === 'comments') return COMMENT_NOTIFICATION_KINDS.includes(item.kind)
      if (category === 'shares') return SHARE_NOTIFICATION_KINDS.includes(item.kind)
      return true
    })
  }, [notifications, tab, category])

  const visibleIds = useMemo(() => new Set(filtered.map(item => item.id)), [filtered])
  const selectedIds = useMemo(
    () => [...rawSelected].filter(id => visibleIds.has(id)),
    [rawSelected, visibleIds],
  )
  const selectedSet = useMemo(() => new Set(selectedIds), [selectedIds])
  const allSelected = filtered.length > 0 && selectedIds.length === filtered.length
  const someSelected = selectedIds.length > 0 && !allSelected

  const toggleSelect = useCallback((id: string, shiftKey: boolean) => {
    setRawSelected(prev => {
      const next = new Set(prev)
      if (shiftKey && lastClickedIdRef.current) {
        const start = filtered.findIndex(item => item.id === lastClickedIdRef.current)
        const end = filtered.findIndex(item => item.id === id)
        if (start >= 0 && end >= 0) {
          const [lo, hi] = start < end ? [start, end] : [end, start]
          const shouldSelect = !prev.has(id)
          for (let i = lo; i <= hi; i++) {
            const row = filtered[i]
            if (!row) continue
            if (shouldSelect) next.add(row.id)
            else next.delete(row.id)
          }
          lastClickedIdRef.current = id
          return next
        }
      }
      if (next.has(id)) next.delete(id)
      else next.add(id)
      lastClickedIdRef.current = id
      return next
    })
  }, [filtered])

  const toggleSelectAll = useCallback(() => {
    if (allSelected) {
      setRawSelected(new Set())
    } else {
      setRawSelected(new Set(filtered.map(item => item.id)))
    }
  }, [allSelected, filtered])

  const handleBatchDelete = async () => {
    if (selectedIds.length === 0 || deletingBatch) return
    setDeletingBatch(true)
    try {
      await removeMany(selectedIds)
      setRawSelected(new Set())
    } finally {
      setDeletingBatch(false)
    }
  }

  return (
    <AppFrame
      topbarLeft={<strong>{msg('Notifications')}</strong>}
      topbarRight={
        <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
          <Button size="sm" icon="settings" onClick={() => void navigate('/settings')}>{msg('Settings')}</Button>
          {canWrite && unreadCount > 0 && (
            <Button size="sm" variant="primary" icon="check" onClick={() => void markAllRead()}>
              {msg('Mark all read')}</Button>
          )}
        </div>
      }
    >
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 860 }}>
          <div className="fl-page-head">
            <div>
              <h1>{msg('Notifications')}</h1>
              <p className="fl-muted fl-small" style={{ marginTop: 4 }}>
                {msg('Mentions, comment threads, replies, and shared documents across your workspace.')}</p>
            </div>
          </div>

          {status === 'loading' ? (
            <div style={{ padding: '40px 0', display: 'flex', justifyContent: 'center' }}>
              <LoadingStatus>{msg('Loading notifications…')}</LoadingStatus>
            </div>
          ) : status === 'unavailable' ? (
            <EmptyState
              icon="bell"
              title={msg('Notifications unavailable')}
              description={msg('Your current role does not include notification access.')}
            />
          ) : status === 'failed' && error ? (
            <Alert tone="danger">
              <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}>
                <span>{error.message}</span>
                <Button size="sm" onClick={refresh}>{msg('Retry')}</Button>
              </div>
            </Alert>
          ) : (
            <>
              <DesktopPushControl variant="card" />

              <div className="fl-notif-bar">
                <div className="fl-notif-bar__group" role="tablist" aria-label={msg('Read state')}>
                  {STATUS_TABS.map(item => {
                    const active = tab === item
                    return (
                      <button
                        key={item}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        className={cx('fl-notif-tab', active && 'is-active')}
                        onClick={() => setTab(item)}
                      >
                        <span>{item === 'all' ? msg('All') : msg('Unread')}</span>
                        {item === 'unread' && unreadCount > 0 && (
                          <span className="fl-notif-tab__count">{unreadCount}</span>
                        )}
                      </button>
                    )
                  })}
                </div>

                <div className="fl-notif-bar__group" role="group" aria-label={msg('Category filter')}>
                  {CATEGORY_TABS.map(cat => {
                    const active = category === cat.id
                    return (
                      <button
                        key={cat.id}
                        type="button"
                        aria-pressed={active}
                        className={cx('fl-notif-tab', active && 'is-active')}
                        onClick={() => setCategory(cat.id)}
                      >
                        {cat.label}
                      </button>
                    )
                  })}
                </div>
              </div>

              {canWrite && filtered.length > 0 && (
                <div className="fl-notif-bulk">
                  <label className="fl-notif-bulk__select">
                    <input
                      type="checkbox"
                      checked={allSelected}
                      ref={el => { if (el) el.indeterminate = someSelected }}
                      onChange={toggleSelectAll}
                    />
                    <span>
                      {selectedIds.length > 0
                        ? msg('{length} selected', { length: selectedIds.length })
                        : msg('Select all ({length})', { length: filtered.length })}
                    </span>
                  </label>
                  {selectedIds.length > 0 && (
                    <Button
                      size="sm"
                      variant="danger"
                      icon="trash"
                      busy={deletingBatch}
                      onClick={() => void handleBatchDelete()}
                    >
                      {msg('Delete selected')}</Button>
                  )}
                </div>
              )}

              {filtered.length === 0 ? (
                <section className="fl-card">
                  <EmptyState
                    icon="bell"
                    title={tab === 'unread' ? msg('No unread notifications') : msg('No notifications here')}
                    description={tab === 'unread'
                      ? msg('You’ve read everything in this view.')
                      : msg('Mentions, comments, replies, and shared documents will show up here.')}
                  />
                </section>
              ) : (
                <section className="fl-card" style={{ padding: 8 }}>
                  <ul className="fl-notif-list">
                    {filtered.map(item => (
                      <NotificationRow
                        key={item.id}
                        item={item}
                        canWrite={canWrite}
                        selectable={canWrite}
                        selected={selectedSet.has(item.id)}
                        onToggleSelect={toggleSelect}
                        onMarkRead={markRead}
                        onDelete={remove}
                      />
                    ))}
                  </ul>
                </section>
              )}
            </>
          )}
        </div>
      </div>
    </AppFrame>
  )
}
