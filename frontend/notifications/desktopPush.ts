import { msg } from '../i18n/messages.ts'
import { PUSH_SUBSCRIPTION_PATH, type DeletePushSubscriptionBody } from '#shared/push.ts'
import { inDesktopApp } from '../desktopApp.ts'
import { withBase } from '../lib/base.ts'

/** Decodes a URL-safe Base64 VAPID public key into the byte buffer `pushManager.subscribe` expects. */
export function urlBase64ToUint8Array(base64url: string): Uint8Array<ArrayBuffer> {
  const padding = '='.repeat((4 - (base64url.length % 4)) % 4)
  const base64 = (base64url + padding).replace(/-/g, '+').replace(/_/g, '/')
  const raw = window.atob(base64)
  const buffer = new ArrayBuffer(raw.length)
  const out = new Uint8Array(buffer)
  for (let i = 0; i < raw.length; i++) out[i] = raw.charCodeAt(i)
  return out
}

/** Compares two byte arrays for matching VAPID `applicationServerKey` values. */
export function sameKeyBytes(a: ArrayBuffer | null, b: Uint8Array): boolean {
  if (!a || a.byteLength !== b.byteLength) return false
  const view = new Uint8Array(a)
  for (let i = 0; i < view.length; i++) {
    if (view[i] !== b[i]) return false
  }
  return true
}

/** Identifies the vendor push relay for display badges (e.g. Chrome FCM, Edge WNS). */
export function detectPushService(endpoint: string): string {
  try {
    const host = new URL(endpoint).hostname.toLowerCase()
    if (host === 'fcm.googleapis.com' || host === 'android.googleapis.com') return 'Chrome (FCM)'
    if (host.endsWith('.notify.windows.com')) return 'Edge (WNS)'
    if (host === 'web.push.apple.com' || host.endsWith('.push.apple.com')) return 'Safari (APNs)'
    if (host === 'updates.push.services.mozilla.com' || host.endsWith('.push.services.mozilla.com')) return 'Firefox (Autopush)'
  } catch { /* ignore */ }
  return msg('Browser push')
}

/** Broadcasts local subscription changes so the bell's popover and Settings stay in sync. */
export const desktopPushEvents = new EventTarget()
export function notifyDesktopPushChanged(): void {
  desktopPushEvents.dispatchEvent(new Event('change'))
}

export function isDesktopPushSupported(): boolean {
  return (
    // The desktop app's window has no push service: the app shows the notifications (desktopApp.ts).
    !inDesktopApp
    && window.isSecureContext
    && 'serviceWorker' in navigator
    && 'PushManager' in window
    && 'Notification' in window
  )
}

export function swUrl(): string {
  return withBase('/sw.js')
}

export function swScope(): string {
  return withBase('/')
}

export async function getExistingPushSubscription(): Promise<PushSubscription | null> {
  if (!isDesktopPushSupported()) return null
  const registration = await navigator.serviceWorker.getRegistration(swScope())
  if (!registration) return null
  return registration.pushManager.getSubscription()
}

/**
 * Best-effort cleanup on sign-out: removes this browser's endpoint from Folio while the
 * session cookie is still active, then unsubscribes locally in PushManager. Never blocks sign-out.
 */
export async function unsubscribeCurrentBrowserPush(): Promise<void> {
  try {
    const sub = await getExistingPushSubscription()
    if (!sub) return
    // Plain fetch, not api(): a plugin's request.intercept hook must never delay or stop signing out, and a
    // failure here must not set off api()'s signed-out handling while the session is closing anyway.
    await fetch(withBase(PUSH_SUBSCRIPTION_PATH), {
      method: 'DELETE',
      credentials: 'same-origin',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ endpoint: sub.endpoint } satisfies DeletePushSubscriptionBody),
    }).catch(() => undefined)
    await sub.unsubscribe().catch(() => undefined)
  } catch {
    // Never prevent signing out if PushManager or SW inspection fails.
  }
}
