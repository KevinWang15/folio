import { msg } from '../i18n/messages.ts'
import type { MouseEvent } from 'react'
import { useNavigate } from 'react-router'
import type { NotificationKind, NotificationView } from '#shared/notifications.ts'
import { cx, formatRelativeTime } from '../lib/utils.ts'
import { Badge, Icon, IconButton, type IconName } from '../ui/index.ts'

const KIND_META: Record<NotificationKind, { icon: IconName; label: string }> = {
  mention: { icon: 'user', get label() { return msg('Mention') } },
  comment: { icon: 'comment', get label() { return msg('Comment') } },
  reply: { icon: 'comment', get label() { return msg('Reply') } },
  share: { icon: 'share', get label() { return msg('Shared') } },
  suggestion: { icon: 'suggest', get label() { return msg('Suggestion') } },
  version: { icon: 'history', get label() { return msg('Version') } },
}

export function NotificationRow({
  item,
  compact = false,
  canWrite,
  selectable = false,
  selected = false,
  onToggleSelect,
  onMarkRead,
  onDelete,
  onOpen,
}: {
  item: NotificationView
  compact?: boolean
  canWrite: boolean
  selectable?: boolean
  selected?: boolean
  onToggleSelect?: (id: string, shiftKey: boolean) => void
  onMarkRead: (id: string, read: boolean) => Promise<void>
  onDelete: (id: string) => Promise<void>
  onOpen?: () => void
}) {
  const navigate = useNavigate()
  const meta = KIND_META[item.kind] ?? KIND_META.comment

  const handleOpen = (e: MouseEvent) => {
    if ((e.target as HTMLElement).closest('button, input, label')) return
    if (!item.read && canWrite) void onMarkRead(item.id, true)
    onOpen?.()
    if (item.href && item.href !== '/notifications') {
      void navigate(item.href)
    }
  }

  return (
    <li
      className={cx(
        'fl-notif-row',
        !item.read && 'is-unread',
        compact && 'fl-notif-row--compact',
        selected && 'is-selected',
      )}
    >
      {selectable && onToggleSelect && (
        <label className="fl-notif-row__check" onClick={e => e.stopPropagation()}>
          <input
            type="checkbox"
            checked={selected}
            aria-label={msg('Select notification: {message}', { message: item.message })}
            onChange={() => undefined}
            onClick={e => onToggleSelect(item.id, e.shiftKey)}
          />
        </label>
      )}

      <div
        role="button"
        tabIndex={0}
        className="fl-notif-row__main"
        onClick={handleOpen}
        onKeyDown={e => {
          if (e.key === 'Enter' || e.key === ' ') {
            e.preventDefault()
            if (!item.read && canWrite) void onMarkRead(item.id, true)
            onOpen?.()
            if (item.href && item.href !== '/notifications') void navigate(item.href)
          }
        }}
      >
        <span className={cx('fl-notif-row__icon', !item.read && 'is-unread')} aria-hidden="true">
          <Icon name={meta.icon} size={14} />
        </span>

        <div className="fl-notif-row__body">
          <div className="fl-notif-row__top">
            <Badge tone={item.read ? 'neutral' : 'accent'}>{meta.label}</Badge>
            {item.documentTitle && (
              <span className="fl-notif-row__doc" title={item.documentTitle}>
                {item.documentTitle}
              </span>
            )}
            <span className="fl-notif-row__time">{formatRelativeTime(item.createdAt)}</span>
          </div>
          <p className="fl-notif-row__msg">{item.message}</p>
        </div>

        {!item.read && <span className="fl-notif-row__dot" aria-label={msg('Unread')} />}
      </div>

      {canWrite && (
        <div className="fl-notif-row__actions">
          <IconButton
            icon={item.read ? 'bell' : 'check'}
            size="sm"
            label={item.read ? msg('Mark as unread') : msg('Mark as read')}
            onClick={e => {
              e.stopPropagation()
              void onMarkRead(item.id, !item.read)
            }}
          />
          <IconButton
            icon="trash"
            size="sm"
            label={msg('Delete notification')}
            onClick={e => {
              e.stopPropagation()
              void onDelete(item.id)
            }}
          />
        </div>
      )}
    </li>
  )
}
