// What Inkling says, shared between the toast hook and the overlay. The overlay subscribes to changes.
let message = null
const listeners = new Set()

export function say(text, { tone = 'info', ms = 6000 } = {}) {
  message = { text, tone, id: Date.now() + Math.random(), ms }
  for (const listener of listeners) listener(message)
}

export function hush() {
  message = null
  for (const listener of listeners) listener(null)
}

export function onSay(listener) {
  listeners.add(listener)
  listener(message)
  return () => listeners.delete(listener)
}
