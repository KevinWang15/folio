import type { NotificationView } from '#shared/notifications.ts'

export interface FormattedPushAlert {
  title: string
  body: string
  href: string
  tag: string
}

function truncate(text: string, max = 140): string {
  const cleaned = text.replace(/\s+/g, ' ').trim()
  return cleaned.length <= max ? cleaned : `${cleaned.slice(0, max - 1)}…`
}

export function formatTestPush(): FormattedPushAlert {
  return {
    title: 'Folio desktop notifications are working',
    body: 'This browser is connected and will receive instant alerts for mentions, comments, and shared documents.',
    href: '/notifications',
    tag: 'folio-push-test',
  }
}

export function formatEmptyPushFallback(): FormattedPushAlert {
  return {
    title: 'Folio',
    body: 'You have a new notification in Folio.',
    href: '/notifications',
    tag: 'folio-unread',
  }
}

export function formatNotificationForPush(item: NotificationView): FormattedPushAlert {
  const actor = item.actorName || 'Someone'
  const doc = item.documentTitle || 'a document'
  const preview = item.snippet ? truncate(item.snippet) : truncate(item.message)

  let title: string
  let body: string

  switch (item.kind) {
    case 'mention':
      title = `${actor} mentioned you in "${doc}"`
      body = preview
      break
    case 'comment':
      title = `${actor} commented on "${doc}"`
      body = preview
      break
    case 'reply':
      title = `${actor} replied in "${doc}"`
      body = preview
      break
    case 'share':
      title = `${actor} shared "${doc}" with you`
      body = item.roleName ? `Granted ${item.roleName} access.` : preview
      break
    case 'suggestion':
      title = `${actor} suggested changes in "${doc}"`
      body = preview
      break
    case 'version':
      title = `${actor} saved a version of "${doc}"`
      body = preview
      break
  }

  return {
    title: truncate(title, 96),
    body,
    href: item.href || '/notifications',
    tag: `folio-notification-${item.id}`,
  }
}
