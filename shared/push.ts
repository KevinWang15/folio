/**
 * Zero-data Web Push ("tickle") desktop notifications (RFC 8292 VAPID):
 *
 *   GET    /api/notifications/push/config         whether push is enabled and Folio's VAPID public key
 *   PUT    /api/notifications/push/subscription   registers or refreshes this browser's push endpoint
 *   DELETE /api/notifications/push/subscription   removes this browser's push endpoint (204)
 *   POST   /api/notifications/push/test           sends a real wake-up ping to this browser (now or delayed)
 *   GET    /api/notifications/push/latest         called by `/sw.js` on wake-up to fetch the formatted alert
 *
 * Push relays (Chrome FCM, Edge WNS, Safari APNs, Firefox Autopush) only ever receive an empty
 * `Content-Length: 0` wake-up ping signed with Folio's self-generated VAPID keypair; zero
 * internal document titles or comment text leave Folio through third-party push servers.
 */
export const PUSH_BASE_PATH = '/api/notifications/push'
export const PUSH_CONFIG_PATH = `${PUSH_BASE_PATH}/config`
export const PUSH_SUBSCRIPTION_PATH = `${PUSH_BASE_PATH}/subscription`
export const PUSH_TEST_PATH = `${PUSH_BASE_PATH}/test`
export const PUSH_LATEST_PATH = `${PUSH_BASE_PATH}/latest`

export const PUSH_LIMITS = {
  endpoint: 2048,
  subscriptionsPerUser: 20,
  testDelayMaxSeconds: 10,
} as const

export interface PushConfigResponse {
  enabled: boolean
  vapidPublicKey: string | null
}

export interface UpsertPushSubscriptionBody {
  endpoint: string
}

export interface UpsertPushSubscriptionResponse {
  subscribed: true
  pushService: string
}

export interface DeletePushSubscriptionBody {
  endpoint: string
}

export interface SendPushTestBody {
  endpoint: string
  /** Optional delay before sending the wake-up ping (e.g. 5s so the user can close the tab first). */
  delaySeconds?: number
}

export type SendPushTestResponse =
  | {
    scheduled: true
    delaySeconds: number
    pushService: string
  }
  | {
    scheduled: false
    ok: boolean
    pushService: string
    status: number | null
    latencyMs: number
    expired?: boolean
    error?: string
  }

export interface PushLatestResponse {
  kind: 'test' | 'notification' | 'empty'
  title: string
  body: string
  href: string
  tag: string
  unreadCount: number
}
