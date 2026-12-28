/*
 * Folio zero-data Web Push service worker.
 *
 * External push relays (Chrome FCM, Edge WNS, Safari APNs, Firefox Autopush) only ever carry an
 * empty wake-up ping. On wake-up, this worker fetches the notification summary directly from Folio
 * using the browser's authenticated session cookie, notifies open tabs to refresh immediately,
 * and opens or focuses the target document/comment on click.
 */

self.addEventListener('install', () => {
  self.skipWaiting()
})

self.addEventListener('activate', event => {
  event.waitUntil(self.clients.claim())
})

function resolveSameOriginUrl(href, scopeUrl) {
  try {
    const candidate = new URL(href || 'notifications', scopeUrl)
    if (candidate.origin === self.location.origin) return candidate.href
  } catch {
    // Fall through to default notifications route.
  }
  return new URL('notifications', scopeUrl).href
}

self.addEventListener('push', event => {
  event.waitUntil((async () => {
    const scopeUrl = new URL(self.registration.scope)
    const iconUrl = new URL('notification-icon.png', scopeUrl).href
    const fallbackHref = new URL('notifications', scopeUrl).pathname
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })

    for (const client of windowClients) {
      try {
        client.postMessage({ type: 'FOLIO_PUSH_RECEIVED' })
      } catch {
        // Ignore closed or unreachable clients.
      }
    }

    let endpointParam = ''
    try {
      const subscription = await self.registration.pushManager.getSubscription()
      if (subscription && subscription.endpoint) {
        endpointParam = `?endpoint=${encodeURIComponent(subscription.endpoint)}`
      }
    } catch {
      // Ignore if pushManager cannot be read.
    }

    const latestUrl = new URL(`api/notifications/push/latest${endpointParam}`, scopeUrl).href
    try {
      const response = await fetch(latestUrl, {
        credentials: 'same-origin',
        cache: 'no-store',
        headers: { Accept: 'application/json' },
      })
      if (response.ok) {
        const data = await response.json()
        if (data && data.kind === 'empty') {
          if (windowClients.some(client => client.visibilityState === 'visible')) return
        }
        const title = (data && typeof data.title === 'string' && data.title) || 'Folio'
        const body = (data && typeof data.body === 'string' && data.body) || 'You have a new notification in Folio.'
        const tag = (data && typeof data.tag === 'string' && data.tag) || 'folio-unread'
        const rawHref = (data && typeof data.href === 'string' && data.href) || '/notifications'
        const href = rawHref.startsWith('/') ? rawHref.slice(1) : rawHref
        await self.registration.showNotification(title, {
          body,
          icon: iconUrl,
          badge: iconUrl,
          tag,
          renotify: true,
          data: { href: new URL(href, scopeUrl).pathname + new URL(href, scopeUrl).search + new URL(href, scopeUrl).hash },
        })
        return
      }
    } catch {
      // Fall through to generic wake-up alert (satisfies userVisibleOnly: true).
    }

    await self.registration.showNotification('Folio', {
      body: 'You have a new notification. Click to open Folio.',
      icon: iconUrl,
      badge: iconUrl,
      tag: 'folio-unread',
      renotify: true,
      data: { href: fallbackHref },
    })
  })())
})

self.addEventListener('notificationclick', event => {
  event.notification.close()
  const scopeUrl = new URL(self.registration.scope)
  const rawHref = event.notification.data && typeof event.notification.data.href === 'string'
    ? event.notification.data.href
    : new URL('notifications', scopeUrl).pathname
  const targetUrl = resolveSameOriginUrl(rawHref, scopeUrl)

  event.waitUntil((async () => {
    const windowClients = await self.clients.matchAll({ type: 'window', includeUncontrolled: true })
    const existing = windowClients.find(client => {
      try {
        return new URL(client.url).origin === self.location.origin
      } catch {
        return false
      }
    })
    if (existing) {
      await existing.focus()
      const parsed = new URL(targetUrl)
      const scopePath = scopeUrl.pathname.endsWith('/') ? scopeUrl.pathname.slice(0, -1) : scopeUrl.pathname
      const routePath = scopePath && parsed.pathname.startsWith(scopePath)
        ? (parsed.pathname.slice(scopePath.length) || '/')
        : parsed.pathname
      const clientHref = `${routePath}${parsed.search}${parsed.hash}`
      try {
        existing.postMessage({ type: 'FOLIO_NOTIFICATION_CLICK', href: clientHref })
      } catch {
        if ('navigate' in existing && typeof existing.navigate === 'function') {
          await existing.navigate(targetUrl).catch(() => undefined)
        }
      }
      return
    }
    await self.clients.openWindow(targetUrl)
  })())
})

self.addEventListener('pushsubscriptionchange', event => {
  const scopeUrl = new URL(self.registration.scope)
  event.waitUntil((async () => {
    try {
      const options = event.oldSubscription && event.oldSubscription.options
      if (!options || !options.applicationServerKey) return
      const next = await self.registration.pushManager.subscribe(options)
      await fetch(new URL('api/notifications/push/subscription', scopeUrl).href, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ endpoint: next.endpoint }),
      })
    } catch {
      // If session expired or push service rotated keys, user can re-enable on next visit.
    }
  })())
})
