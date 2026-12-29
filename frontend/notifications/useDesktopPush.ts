import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useState } from 'react'
import {
  PUSH_CONFIG_PATH,
  PUSH_SUBSCRIPTION_PATH,
  PUSH_TEST_PATH,
  type DeletePushSubscriptionBody,
  type PushConfigResponse,
  type SendPushTestBody,
  type SendPushTestResponse,
  type UpsertPushSubscriptionBody,
  type UpsertPushSubscriptionResponse,
} from '#shared/push.ts'
import { api, ApiError } from '../api.ts'
import { notify } from '../lib/notify.ts'
import { useSession } from '../session/SessionProvider.tsx'
import {
  desktopPushEvents,
  detectPushService,
  getExistingPushSubscription,
  isDesktopPushSupported,
  notifyDesktopPushChanged,
  sameKeyBytes,
  swScope,
  swUrl,
  urlBase64ToUint8Array,
} from './desktopPush.ts'

export interface DesktopPushState {
  supported: boolean
  /** `null` while loading server capability; `false` if disabled via WEB_PUSH_ENABLED=false. */
  serverEnabled: boolean | null
  permission: NotificationPermission
  subscribed: boolean
  pushService: string | null
  busy: boolean
  testing: boolean
  error: string | null
  toggle: (next: boolean) => Promise<void>
  sendTest: (delaySeconds?: number) => Promise<void>
}

function isPushServiceNetworkError(error: unknown): boolean {
  const name = error instanceof Error ? error.name : ''
  const msg = error instanceof Error ? error.message.toLowerCase() : String(error).toLowerCase()
  return name === 'AbortError' || msg.includes('push service') || msg.includes('registration failed')
}

export function useDesktopPush(options: { toastErrors?: boolean } = {}): DesktopPushState {
  const { toastErrors = false } = options
  const { session, canGlobal } = useSession()
  const eligible = Boolean(session?.user) && canGlobal('notification.read')
  const supported = isDesktopPushSupported()

  const [serverEnabled, setServerEnabled] = useState<boolean | null>(null)
  const [vapidPublicKey, setVapidPublicKey] = useState<string | null>(null)
  const [permission, setPermission] = useState<NotificationPermission>(() => (
    supported ? Notification.permission : 'default'
  ))
  const [endpoint, setEndpoint] = useState<string | null>(null)
  const [pushService, setPushService] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [testing, setTesting] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [syncVersion, setSyncVersion] = useState(0)

  useEffect(() => {
    const onChange = () => setSyncVersion(v => v + 1)
    desktopPushEvents.addEventListener('change', onChange)
    return () => desktopPushEvents.removeEventListener('change', onChange)
  }, [])

  // Load server push availability + inspect any active browser PushSubscription.
  useEffect(() => {
    if (!eligible || !supported) return
    let cancelled = false
    const controller = new AbortController()
    void (async () => {
      try {
        const config = await api<PushConfigResponse>(PUSH_CONFIG_PATH, { signal: controller.signal })
        if (cancelled) return
        // Publish availability and this browser's subscription together, so the switch never shows "off"
        // for a browser that turns out to be subscribed.
        const publish = (subscription: string | null) => {
          setServerEnabled(config.enabled)
          setVapidPublicKey(config.vapidPublicKey)
          setPermission(Notification.permission)
          setEndpoint(subscription)
          setPushService(subscription ? detectPushService(subscription) : null)
        }
        if (!config.enabled || !config.vapidPublicKey) return publish(null)

        const existing = await getExistingPushSubscription()
        if (cancelled) return
        if (existing && Notification.permission === 'granted') {
          const expectedKey = urlBase64ToUint8Array(config.vapidPublicKey)
          if (sameKeyBytes(existing.options.applicationServerKey, expectedKey)) {
            publish(existing.endpoint)
            // Keep server registration fresh silently (also transfers endpoint on account switch).
            void api<UpsertPushSubscriptionResponse>(PUSH_SUBSCRIPTION_PATH, {
              method: 'PUT',
              body: { endpoint: existing.endpoint } satisfies UpsertPushSubscriptionBody,
            })
              .then(res => { if (!cancelled) setPushService(res.pushService) })
              .catch(() => undefined)
          } else {
            await existing.unsubscribe().catch(() => undefined)
            if (!cancelled) publish(null)
          }
        } else {
          publish(null)
        }
      } catch {
        if (!cancelled) setServerEnabled(false)
      }
    })()
    return () => {
      cancelled = true
      controller.abort()
    }
  }, [eligible, supported, syncVersion])

  const reportError = useCallback((message: string) => {
    setError(message)
    if (toastErrors) notify.error(message)
  }, [toastErrors])

  const enable = useCallback(async () => {
    if (!supported || !vapidPublicKey || busy) return
    setBusy(true)
    setError(null)
    try {
      const result = await Notification.requestPermission()
      setPermission(result)
      if (result !== 'granted') {
        reportError(msg('Browser notifications are blocked for this site. Allow notifications in your browser site settings and try again.'))
        return
      }

      const registration = await navigator.serviceWorker.register(swUrl(), {
        scope: swScope(),
        updateViaCache: 'none',
      })
      await navigator.serviceWorker.ready

      const expectedKey = urlBase64ToUint8Array(vapidPublicKey)
      let subscription = await registration.pushManager.getSubscription()
      if (subscription && !sameKeyBytes(subscription.options.applicationServerKey, expectedKey)) {
        await subscription.unsubscribe().catch(() => undefined)
        subscription = null
      }
      if (!subscription) {
        subscription = await registration.pushManager.subscribe({
          userVisibleOnly: true,
          applicationServerKey: expectedKey,
        })
      }

      const res = await api<UpsertPushSubscriptionResponse>(PUSH_SUBSCRIPTION_PATH, {
        method: 'PUT',
        body: { endpoint: subscription.endpoint } satisfies UpsertPushSubscriptionBody,
      })
      setEndpoint(subscription.endpoint)
      setPushService(res.pushService)
      notifyDesktopPushChanged()
      notify.success(msg('Desktop notifications enabled via {pushService}', { pushService: res.pushService }))
    } catch (err) {
      const message = isPushServiceNetworkError(err)
        ? msg('Could not reach the browser push service. If Chrome cannot reach Google FCM on this network, try Microsoft Edge (Windows Push) or check your proxy.')
        : err instanceof ApiError
          ? err.message
          : msg('Failed to enable desktop notifications: {value}', { value: err instanceof Error ? err.message : String(err) })
      reportError(message)
    } finally {
      setBusy(false)
    }
  }, [supported, vapidPublicKey, busy, reportError])

  const disable = useCallback(async () => {
    if (busy) return
    setBusy(true)
    setError(null)
    try {
      const existing = await getExistingPushSubscription()
      const currentEndpoint = existing?.endpoint ?? endpoint
      if (currentEndpoint) {
        await api<void>(PUSH_SUBSCRIPTION_PATH, {
          method: 'DELETE',
          body: { endpoint: currentEndpoint } satisfies DeletePushSubscriptionBody,
        })
      }
      if (existing) await existing.unsubscribe()
      setEndpoint(null)
      setPushService(null)
      notifyDesktopPushChanged()
      notify.success(msg('Desktop notifications turned off for this browser'))
    } catch (err) {
      reportError(err instanceof Error ? err.message : msg('Failed to turn off desktop notifications.'))
    } finally {
      setBusy(false)
    }
  }, [busy, endpoint, reportError])

  const toggle = useCallback(async (next: boolean) => {
    if (next) await enable()
    else await disable()
  }, [enable, disable])

  const sendTest = useCallback(async (delaySeconds = 0) => {
    if (!endpoint || testing) return
    setTesting(true)
    setError(null)
    try {
      const res = await api<SendPushTestResponse>(PUSH_TEST_PATH, {
        method: 'POST',
        body: { endpoint, delaySeconds } satisfies SendPushTestBody,
      })
      if (res.scheduled) {
        notify.success(msg('Test notification scheduled in {delaySeconds}s via {pushService}', { delaySeconds: res.delaySeconds, pushService: res.pushService }))
        return
      }
      if (res.ok) {
        notify.success(msg('Test notification sent via {pushService} ({latencyMs}ms)', { pushService: res.pushService, latencyMs: res.latencyMs }))
      } else if (res.expired) {
        const existing = await getExistingPushSubscription()
        await existing?.unsubscribe().catch(() => undefined)
        setEndpoint(null)
        setPushService(null)
        notifyDesktopPushChanged()
        reportError(msg('This browser’s push subscription expired. Toggle desktop notifications back on to re-subscribe.'))
      } else {
        reportError(msg('Push delivery failed ({value}).', { value: res.error ?? (res.status !== null ? `HTTP ${res.status}` : msg('Network error')) }))
      }
    } catch (err) {
      reportError(err instanceof Error ? err.message : msg('Could not send test notification.'))
    } finally {
      setTesting(false)
    }
  }, [endpoint, testing, reportError])

  const active = eligible && supported
  return {
    supported,
    serverEnabled: active ? serverEnabled : null,
    permission,
    subscribed: active && endpoint !== null && permission === 'granted',
    pushService: active && endpoint !== null && permission === 'granted' ? pushService : null,
    busy,
    testing,
    error,
    toggle,
    sendTest,
  }
}
