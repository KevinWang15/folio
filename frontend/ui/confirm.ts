import type { ReactNode } from 'react'

export interface ConfirmOptions {
  title: string
  message: ReactNode
  confirmLabel?: string
  cancelLabel?: string
  tone?: 'default' | 'danger'
}

export interface PendingConfirm {
  options: ConfirmOptions
  resolve: (accepted: boolean) => void
}

type ConfirmListener = (next: PendingConfirm | null) => void

let activeListener: ConfirmListener | null = null
const queue: PendingConfirm[] = []
let current: PendingConfirm | null = null

export function pumpConfirmQueue() {
  if (current || queue.length === 0) return
  current = queue.shift() ?? null
  activeListener?.(current)
}

export function settleConfirm(accepted: boolean) {
  const item = current
  current = null
  activeListener?.(null)
  item?.resolve(accepted)
  pumpConfirmQueue()
}

export function registerConfirmListener(listener: ConfirmListener): () => void {
  activeListener = listener
  pumpConfirmQueue()
  return () => {
    if (activeListener === listener) activeListener = null
  }
}

export function getCurrentConfirm(): PendingConfirm | null {
  return current
}

/**
 * In-app confirmation modal replacing browser-blocking `window.confirm`.
 * Always resolves to `false` if no `<ConfirmHost />` is mounted.
 */
export function confirm(options: ConfirmOptions): Promise<boolean> {
  if (!activeListener) {
    return Promise.resolve(false)
  }
  return new Promise<boolean>(resolve => {
    queue.push({ options, resolve })
    pumpConfirmQueue()
  })
}
