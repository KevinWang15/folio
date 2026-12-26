/** One in-flight invocation per UI action. Different targets remain independent. */
export class PendingActions {
  private readonly active = new Map<string, string>()
  private readonly listeners = new Map<string, Set<() => void>>()

  has(key: string) {
    return this.active.has(key)
  }

  owner(key: string) {
    return this.active.get(key)
  }

  subscribe(key: string, listener: () => void) {
    const group = this.listeners.get(key) ?? new Set()
    group.add(listener)
    this.listeners.set(key, group)
    return () => {
      group.delete(listener)
      if (!group.size) this.listeners.delete(key)
    }
  }

  private notify(key: string) {
    this.listeners.get(key)?.forEach(listener => listener())
  }

  async run(key: string, action: () => unknown, owner = key): Promise<void> {
    // Claim the key before invoking the handler, even before React can render disabled.
    if (this.active.has(key)) return
    this.active.set(key, owner)
    let pending = false
    try {
      const result = action()
      if (!result || typeof (result as PromiseLike<unknown>).then !== 'function') return
      pending = true
      this.notify(key)
      await result
    } finally {
      this.active.delete(key)
      if (pending) this.notify(key)
    }
  }
}
