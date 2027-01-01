// The line to the native part (desktop/native): what it gives as --native-pipe (on Windows its
// named pipe, `\\.\pipe\folio-<user>`; on macOS its Unix socket,
// `~/Library/Application Support/Folio/folio.sock`), newline-delimited JSON requests with ids,
// their replies, and the events it pushes (desktop/native's instance and requests modules). The
// window attaches as the app's window, asks it for the token's state, hands it tokens, the AI
// connection and the server; the native part pushes it what to show.
import { EventEmitter } from 'node:events'
import net from 'node:net'

const MAX_LINE = 64 * 1024

/**
 * A connection to the native part. Emits 'event' ({ event, ... }) for what it pushes, and 'close'.
 */
export class Native extends EventEmitter {
  #socket = null
  #buffer = ''
  #next = 1
  #pending = new Map()

  get connected() {
    return this.#socket !== null
  }

  /** Connects to --native-pipe's address (rejects when nothing listens there). */
  connect(address) {
    return new Promise((resolve, reject) => {
      const socket = net.connect(address)
      socket.setEncoding('utf8')
      socket.once('connect', () => {
        this.#socket = socket
        socket.off('error', reject)
        socket.on('error', () => {})
        resolve()
      })
      socket.once('error', reject)
      socket.on('data', chunk => this.#receive(chunk))
      socket.on('close', () => {
        const was = this.#socket === socket
        if (was) this.#socket = null
        for (const { reject: fail } of this.#pending.values()) fail(new Error('the app closed the connection'))
        this.#pending.clear()
        this.#buffer = ''
        if (was) this.emit('close')
      })
    })
  }

  #receive(chunk) {
    this.#buffer += chunk
    if (this.#buffer.length > MAX_LINE * 4) {
      this.#socket?.destroy()
      return
    }
    let newline
    while ((newline = this.#buffer.indexOf('\n')) >= 0) {
      const line = this.#buffer.slice(0, newline)
      this.#buffer = this.#buffer.slice(newline + 1)
      let message
      try {
        message = JSON.parse(line)
      } catch {
        continue
      }
      if (typeof message.id === 'number' && this.#pending.has(message.id)) {
        const { resolve, reject } = this.#pending.get(message.id)
        this.#pending.delete(message.id)
        if (message.error !== undefined) reject(new Error(String(message.error)))
        else resolve(message.result)
      } else if (typeof message.event === 'string') {
        this.emit('event', message)
      }
    }
  }

  /** A request to the native part; resolves with its result. */
  call(method, params = null) {
    if (!this.#socket) return Promise.reject(new Error('not connected to the app'))
    const id = this.#next++
    return new Promise((resolve, reject) => {
      this.#pending.set(id, { resolve, reject })
      this.#socket.write(`${JSON.stringify({ id, method, params })}\n`)
    })
  }

  close() {
    this.#socket?.end()
  }
}
