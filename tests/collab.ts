import assert from 'node:assert/strict'
import { once } from 'node:events'
import type { TestContext } from 'node:test'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import WebSocket from 'ws'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import type { RoomEvent } from '#shared/collab.ts'
import type { TestHarness } from './helpers.ts'

/** Starts the harness's server with live collaboration and returns the room URL of a document. */
export async function listen(harness: TestHarness): Promise<(docId: string) => string> {
  const { app, collab } = harness.folio
  collab.attach(app.server)
  const address = await app.listen({ host: '127.0.0.1', port: 0 })
  return docId => `${address.replace(/^http/, 'ws')}/ws/docs/${docId}`
}

/** A sync-protocol update frame, as a client sends it. */
function syncFrame(update: Uint8Array): Uint8Array {
  const frame = encoding.createEncoder()
  encoding.writeVarUint(frame, 0)
  syncProtocol.writeUpdate(frame, update)
  return encoding.toUint8Array(frame)
}

export interface RoomClient {
  ws: WebSocket
  /** This client's copy of the room, which applies everything the server sends. */
  doc: Y.Doc
  /** The close code, once the server closes the socket. */
  closed: Promise<number>
  send(update: Uint8Array): void
  /** The next event of this type. */
  event(type: RoomEvent['type']): Promise<RoomEvent>
  /** Sends a checkpoint and waits for the server to acknowledge it as saved. */
  checkpoint(id: number): Promise<void>
  /**
   * Resolves once the server has handled everything this client sent before, and this client has
   * received everything the server sent it until then. Rejects if the server closes the socket instead.
   */
  roundTrip(): Promise<void>
}

/** Joins a document's room and resolves once the client holds the room's state. */
export function joinRoom(t: TestContext, url: string, cookie: string, headers: Record<string, string> = {}): Promise<RoomClient> {
  const ws = new WebSocket(url, { headers: { cookie, ...headers } })
  ws.binaryType = 'arraybuffer'
  const doc = new Y.Doc()
  t.after(() => {
    ws.terminate()
    doc.destroy()
  })
  const closed = new Promise<number>(resolve => ws.on('close', code => resolve(code)))
  const event = (type: RoomEvent['type']) => new Promise<RoomEvent>(resolve => {
    const receive = (raw: WebSocket.RawData, binary: boolean) => {
      if (binary) return
      const received = JSON.parse(raw.toString()) as RoomEvent
      if (received.type !== type) return
      ws.off('message', receive)
      resolve(received)
    }
    ws.on('message', receive)
  })
  const client: RoomClient = {
    ws,
    doc,
    closed,
    send: update => ws.send(syncFrame(update)),
    event,
    async checkpoint(id) {
      const saved = event('saved')
      ws.send('checkpoint:' + id)
      assert.deepEqual(await saved, { type: 'saved', id })
    },
    async roundTrip() {
      const pong = once(ws, 'pong')
      ws.ping()
      const code = await Promise.race([pong.then(() => null), closed])
      if (code !== null) throw new Error(`The room closed with ${code}`)
    },
  }
  return new Promise((resolve, reject) => {
    ws.on('unexpected-response', (_request, response) => {
      response.resume()
      reject(new Error(`refused ${response.statusCode}`))
    })
    ws.on('error', reject)
    ws.on('open', () => {
      const frame = encoding.createEncoder()
      encoding.writeVarUint(frame, 0)
      syncProtocol.writeSyncStep1(frame, doc)
      ws.send(encoding.toUint8Array(frame))
    })
    ws.on('message', (raw, binary) => {
      if (!binary) return
      const decoder = decoding.createDecoder(new Uint8Array(raw as ArrayBuffer))
      if (decoding.readVarUint(decoder) !== 0) return
      if (syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), doc, 'server') === syncProtocol.messageYjsSyncStep2) {
        resolve(client)
      }
    })
  })
}
