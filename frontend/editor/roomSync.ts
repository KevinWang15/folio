import { createWebSocketSync, type Awareness, type Y } from 'markora/collab'
import type { RoomEvent } from '#shared/collab.ts'

export type SaveState = 'idle' | 'saving' | 'saved' | 'error'
export type CollabWsStatus = 'connecting' | 'connected' | 'disconnected'

/**
 * Yjs handles merging and retransmission. A successful network sync only means
 * that updates were exchanged. Request a separate durability acknowledgement
 * on the same ordered socket, after the binary update (including on reconnect).
 */
export function connectRoom(doc: Y.Doc, awareness: Awareness, url: string, events: {
  ready(): void
  commentsChanged(): void
  status(status: CollabWsStatus): void
  save(state: SaveState): void
  title(title: string): void
  reset(code: number): void
}) {
  let stopped = false
  let sequence = 0
  let pending = 0
  let timer: ReturnType<typeof setTimeout> | undefined

  function checkpoint() {
    clearTimeout(timer)
    const socket = RoomSocket.current
    if (pending && transport.isSynced() && socket?.readyState === WebSocket.OPEN) {
      socket.send(`checkpoint:${pending}`)
      events.save('saving')
    }
  }

  class RoomSocket extends WebSocket {
    static current?: RoomSocket

    constructor(address: string | URL, protocols?: string | string[]) {
      super(address, protocols)
      RoomSocket.current = this
      this.addEventListener('message', event => {
        if (stopped || this !== RoomSocket.current || typeof event.data !== 'string') return
        const message = JSON.parse(event.data) as RoomEvent
        if (message.type === 'comments-changed') {
          events.commentsChanged()
        } else if (message.type === 'title') {
          events.title(message.title)
        } else if (pending && message.id === pending) {
          if (message.type === 'saved') {
            pending = 0
            events.save('saved')
          } else {
            events.save('error')
          }
        }
      })
      this.addEventListener('close', event => {
        if (stopped || this !== RoomSocket.current) return
        if (event.code === 4001 || event.code === 4003) {
          // An obsolete epoch must never reconnect into its replacement.
          destroy()
          events.reset(event.code)
        }
      })
    }
  }

  const transport = createWebSocketSync(doc, awareness, url, {
    WebSocket: RoomSocket,
    onSynced(synced) {
      if (stopped || !synced) return
      // Peers remember the last awareness clock even after a disconnect.
      // Announce a fresh clock immediately, including when the cursor is idle.
      const local = awareness.getLocalState()
      if (local) awareness.setLocalState(local)
      checkpoint()
      events.status('connected')
      events.ready()
    },
    onStatusChange(status) {
      if (stopped) return
      // This socket is our only provider. On reconnect, accept the server's
      // current snapshot even for peers whose awareness hasn't changed.
      if (status === 'connecting') {
        for (const id of awareness.meta.keys()) {
          if (id !== doc.clientID && !awareness.getStates().has(id)) awareness.meta.delete(id)
        }
      }
      // Stay offline during a retry until the new socket has actually synced.
      if (status === 'disconnected') {
        events.status(status)
        if (pending) events.save('error')
      }
    },
  })

  const fragment = doc.getXmlFragment('prosemirror')
  const changed = (_changes: unknown, tx: Y.Transaction) => {
    if (!tx.local || stopped) return
    pending = ++sequence
    events.save(transport.isSynced() ? 'saving' : 'error')
    // Deep observers run before the transport sends the transaction.
    clearTimeout(timer)
    timer = setTimeout(checkpoint, 75)
  }
  fragment.observeDeep(changed)

  function confirmLeave(event: BeforeUnloadEvent) {
    if (!pending) return
    event.preventDefault()
    event.returnValue = true
  }
  window.addEventListener('beforeunload', confirmLeave)
  function destroy() {
    stopped = true
    clearTimeout(timer)
    window.removeEventListener('beforeunload', confirmLeave)
    fragment.unobserveDeep(changed)
    transport.destroy()
  }
  return { destroy }
}
