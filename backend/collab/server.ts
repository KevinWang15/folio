import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { WebSocket, WebSocketServer } from 'ws'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { isUuid } from '#shared/ids.ts'
import type { Database } from '../db.ts'
import { loadReader } from '../access/load.ts'
import { can, onDocument } from '../access/policy.ts'
import type { Authentication } from '../auth/authentication.ts'
import type { ShareRepository } from '../shares/repository.ts'

const MSG_SYNC = 0
const MSG_AWARENESS = 1
const MAX_AWARENESS_IDS_PER_CLIENT = 4
const MAX_INVALID_FRAMES = 8
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024
const MAX_DOC_BYTES = 4 * 1024 * 1024
const MAX_AWARENESS_BYTES = 32 * 1024
const SAVE_DEBOUNCE_MS = 2_000
const IDLE_TTL_MS = 10 * 60_000
const HEARTBEAT_MS = 25_000

export interface CollabHub {
  attach(server: HttpServer): void
  evictRoom(docId: string, reason?: string): void
  getStats(): { rooms: number; connections: number }
  close(): Promise<void>
}

interface ClientAuth {
  userId: string | null
  canWrite: boolean
  canComment: boolean
}

function safeSend(ws: WebSocket, payload: Uint8Array): void {
  if (ws.readyState !== WebSocket.OPEN) return
  if (ws.bufferedAmount > MAX_BUFFERED_BYTES) {
    ws.terminate()
    return
  }
  try {
    ws.send(payload, err => {
      if (err) {
        try { ws.terminate() } catch { /* ignore */ }
      }
    })
  } catch {
    // ignore closed socket
  }
}

function abortUpgrade(socket: Duplex, statusCode: number, statusText: string): void {
  if (socket.destroyed) return
  const body = `${statusText}\n`
  socket.once('finish', () => socket.destroy())
  socket.end(
    `HTTP/1.1 ${statusCode} ${statusText}\r\n`
    + 'Content-Type: text/plain; charset=utf-8\r\n'
    + `Content-Length: ${Buffer.byteLength(body)}\r\n`
    + 'Connection: close\r\n\r\n'
    + body,
  )
}

function encodeSyncStep1(doc: Y.Doc): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MSG_SYNC)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

function encodeSyncStep2(doc: Y.Doc, stateVector: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MSG_SYNC)
  syncProtocol.writeSyncStep2(encoder, doc, stateVector)
  return encoding.toUint8Array(encoder)
}

function encodeDocUpdate(update: Uint8Array): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MSG_SYNC)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

function encodeAwarenessMessage(awareness: awarenessProtocol.Awareness, clientIds: number[]): Uint8Array {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, MSG_AWARENESS)
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds))
  return encoding.toUint8Array(encoder)
}

function inspectAwarenessClientIds(update: Uint8Array): number[] | null {
  try {
    const decoder = decoding.createDecoder(update)
    const len = decoding.readVarUint(decoder)
    if (len > MAX_AWARENESS_IDS_PER_CLIENT * 2) return null
    const ids: number[] = []
    for (let i = 0; i < len; i++) {
      const clientId = decoding.readVarUint(decoder)
      decoding.readVarUint(decoder)
      const rawState = decoding.readVarString(decoder)
      JSON.parse(rawState)
      ids.push(clientId)
    }
    return ids
  } catch {
    return null
  }
}

function parseDocWsPath(rawUrl: string): { docId: string; query: URLSearchParams } | null {
  try {
    const parsed = new URL(rawUrl, 'http://folio.invalid')
    const match = /^\/ws\/docs\/([^/]+)$/.exec(parsed.pathname)
    if (!match) return null
    const docId = decodeURIComponent(match[1])
    if (!isUuid(docId)) return null
    return { docId, query: parsed.searchParams }
  } catch {
    return null
  }
}

export function createCollabHub({
  db,
  authn,
  shares,
}: {
  db: Database
  authn: Authentication
  shares: ShareRepository
}): CollabHub {
  interface Room {
    docId: string
    doc: Y.Doc
    awareness: awarenessProtocol.Awareness
    clients: Map<WebSocket, { controlledIds: Set<number>; auth: ClientAuth }>
    ownerByClientId: Map<number, WebSocket>
    dirty: boolean
    saveTimer: ReturnType<typeof setTimeout> | null
    idleTimer: ReturnType<typeof setTimeout> | null
    destroyed: boolean
    persistNow(): Promise<void>
    destroy(closeCode?: number, reason?: string): void
  }

  const rooms = new Map<string, Room>()
  const loadingRooms = new Map<string, Promise<Room>>()
  const socketMeta = new WeakMap<WebSocket, { alive: boolean; invalidFrames: number }>()
  let totalConnections = 0
  let closing = false

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_DOC_BYTES + 64 * 1024,
  })
  wss.on('error', () => undefined)

  async function loadOrCreateRoom(docId: string): Promise<Room> {
    const existing = rooms.get(docId)
    if (existing && !existing.destroyed) {
      if (existing.idleTimer) {
        clearTimeout(existing.idleTimer)
        existing.idleTimer = null
      }
      return existing
    }
    const inflight = loadingRooms.get(docId)
    if (inflight) return inflight

    const promise = (async (): Promise<Room> => {
      const { rows: [row] } = await db.query<{ yjsState: Buffer | null }>(
        'SELECT yjs_state AS "yjsState" FROM documents WHERE id = $1 AND trashed_at IS NULL',
        [docId],
      )
      const doc = new Y.Doc({ gc: true })
      if (row?.yjsState && row.yjsState.byteLength > 0) {
        try {
          Y.applyUpdate(doc, new Uint8Array(row.yjsState))
        } catch {
          // Corrupt state recovers cleanly on next seed
        }
      }
      const awareness = new awarenessProtocol.Awareness(doc)
      awareness.setLocalState(null)
      const internal = awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> }
      if (internal._checkInterval) {
        clearInterval(internal._checkInterval)
        internal._checkInterval = undefined
      }

      const room: Room = {
        docId,
        doc,
        awareness,
        clients: new Map(),
        ownerByClientId: new Map(),
        dirty: false,
        saveTimer: null,
        idleTimer: null,
        destroyed: false,
        async persistNow() {
          if (!room.dirty || room.destroyed) return
          room.dirty = false
          const encoded = Buffer.from(Y.encodeStateAsUpdate(room.doc))
          await db.query('UPDATE documents SET yjs_state = $2 WHERE id = $1', [docId, encoded]).catch(() => undefined)
        },
        destroy(closeCode = 1001, reason = 'Room closed') {
          if (room.destroyed) return
          const shouldPersist = room.dirty
          room.destroyed = true
          if (room.saveTimer) clearTimeout(room.saveTimer)
          if (room.idleTimer) clearTimeout(room.idleTimer)
          room.saveTimer = null
          room.idleTimer = null
          doc.off('update', onDocUpdate)
          awareness.off('update', onAwarenessUpdate)
          if (shouldPersist && closeCode !== 4001) {
            const encoded = Buffer.from(Y.encodeStateAsUpdate(room.doc))
            void db.query('UPDATE documents SET yjs_state = $2 WHERE id = $1', [docId, encoded]).catch(() => undefined)
          }
          for (const ws of [...room.clients.keys()]) {
            totalConnections = Math.max(0, totalConnections - 1)
            try { ws.close(closeCode, reason) } catch { /* ignore */ }
          }
          room.clients.clear()
          room.ownerByClientId.clear()
          awareness.destroy()
          doc.destroy()
          rooms.delete(docId)
        },
      }

      const scheduleSave = () => {
        room.dirty = true
        if (room.saveTimer || room.destroyed) return
        room.saveTimer = setTimeout(() => {
          room.saveTimer = null
          void room.persistNow()
        }, SAVE_DEBOUNCE_MS)
        room.saveTimer.unref?.()
      }

      const onDocUpdate = (update: Uint8Array, origin: unknown) => {
        if (room.destroyed) return
        scheduleSave()
        const msg = encodeDocUpdate(update)
        for (const client of room.clients.keys()) {
          if (client !== origin) safeSend(client, msg)
        }
      }

      const onAwarenessUpdate = (
        { added, updated, removed }: { added: number[]; updated: number[]; removed: number[] },
        origin: unknown,
      ) => {
        if (room.destroyed) return
        const changed = [...added, ...updated, ...removed]
        if (changed.length === 0) return
        if (origin instanceof WebSocket) {
          const entry = room.clients.get(origin)
          if (entry) {
            for (const id of added) { entry.controlledIds.add(id); room.ownerByClientId.set(id, origin) }
            for (const id of updated) { entry.controlledIds.add(id); room.ownerByClientId.set(id, origin) }
            for (const id of removed) {
              entry.controlledIds.delete(id)
              if (room.ownerByClientId.get(id) === origin) room.ownerByClientId.delete(id)
            }
          }
        } else {
          for (const id of removed) room.ownerByClientId.delete(id)
        }
        const msg = encodeAwarenessMessage(awareness, changed)
        for (const client of room.clients.keys()) {
          if (client !== origin) safeSend(client, msg)
        }
        for (const id of removed) {
          if (!awareness.states.has(id)) awareness.meta.delete(id)
        }
      }

      doc.on('update', onDocUpdate)
      awareness.on('update', onAwarenessUpdate)
      rooms.set(docId, room)
      return room
    })()

    loadingRooms.set(docId, promise)
    try {
      return await promise
    } finally {
      loadingRooms.delete(docId)
    }
  }

  async function authorizeUpgrade(docId: string, req: IncomingMessage, query: URLSearchParams): Promise<ClientAuth | null> {
    const caller = await authn.callerFromCookieHeader(req.headers.cookie)
    const userId = caller?.user.id ?? null
    const shareToken = query.get('shareToken') ?? undefined
    const sharePassword = query.get('sharePassword') ?? undefined
    const share = await shares.resolveOptional(shareToken, { signedIn: userId !== null, password: sharePassword })

    const { rows: [doc] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
      `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [docId],
    )
    if (!doc) return null

    const reader = await loadReader(db, userId)
    const target = onDocument(doc)
    const ctx = { ownerId: doc.ownerId }
    const shareMatch = share && (share.documentId === doc.id || share.spaceId === doc.spaceId) ? share : null

    const canRead = Boolean(shareMatch) || can(reader.tree, reader.principal, 'doc.read', target, ctx)
    if (!canRead) return null

    const canComment = shareMatch?.role === 'commenter' || shareMatch?.role === 'editor'
      || can(reader.tree, reader.principal, 'doc.comment', target, ctx)
      || can(reader.tree, reader.principal, 'doc.suggest', target, ctx)
    const canWrite = shareMatch?.role === 'editor'
      || can(reader.tree, reader.principal, 'doc.write', target, ctx)

    return { userId, canWrite, canComment }
  }

  function handleConnection(ws: WebSocket, room: Room, auth: ClientAuth): void {
    ws.binaryType = 'arraybuffer'
    totalConnections += 1
    const meta = { alive: true, invalidFrames: 0 }
    socketMeta.set(ws, meta)

    const controlledIds = new Set<number>()
    room.clients.set(ws, { controlledIds, auth })
    if (room.idleTimer) {
      clearTimeout(room.idleTimer)
      room.idleTimer = null
    }

    const recordInvalid = () => {
      meta.invalidFrames += 1
      if (meta.invalidFrames >= MAX_INVALID_FRAMES) ws.close(1002, 'Protocol error')
    }

    ws.on('pong', () => { meta.alive = true })

    ws.on('message', (rawData, isBinary) => {
      if (ws.readyState !== WebSocket.OPEN) return
      meta.alive = true
      if (!isBinary) {
        ws.close(1003, 'Binary frames required')
        return
      }
      const data = rawData instanceof ArrayBuffer
        ? new Uint8Array(rawData)
        : Array.isArray(rawData)
          ? new Uint8Array(Buffer.concat(rawData))
          : new Uint8Array(rawData.buffer, rawData.byteOffset, rawData.byteLength)
      if (data.byteLength === 0) return

      try {
        const decoder = decoding.createDecoder(data)
        const messageType = decoding.readVarUint(decoder)
        if (messageType === MSG_SYNC) {
          const syncType = decoding.readVarUint(decoder)
          if (syncType === syncProtocol.messageYjsSyncStep1) {
            const sv = decoding.readVarUint8Array(decoder)
            safeSend(ws, encodeSyncStep2(room.doc, sv))
          } else if (syncType === syncProtocol.messageYjsSyncStep2 || syncType === syncProtocol.messageYjsUpdate) {
            const update = decoding.readVarUint8Array(decoder)
            // Enforce server-side write/comment authorization: read-only viewers cannot mutate the CRDT doc.
            if (!auth.canWrite && !auth.canComment) return
            if (update.byteLength > MAX_DOC_BYTES) {
              ws.close(1009, 'Document update too large')
              return
            }
            Y.applyUpdate(room.doc, update, ws)
          } else {
            recordInvalid()
          }
        } else if (messageType === MSG_AWARENESS) {
          const update = decoding.readVarUint8Array(decoder)
          if (update.byteLength > MAX_AWARENESS_BYTES) {
            ws.close(1009, 'Awareness payload too large')
            return
          }
          const incomingIds = inspectAwarenessClientIds(update)
          if (!incomingIds) {
            recordInvalid()
            return
          }
          let newCount = 0
          for (const id of incomingIds) {
            const owner = room.ownerByClientId.get(id)
            if (owner && owner !== ws) {
              recordInvalid()
              return
            }
            if (!controlledIds.has(id)) newCount += 1
          }
          if (controlledIds.size + newCount > MAX_AWARENESS_IDS_PER_CLIENT) {
            recordInvalid()
            return
          }
          awarenessProtocol.applyAwarenessUpdate(room.awareness, update, ws)
        } else {
          recordInvalid()
        }
      } catch {
        recordInvalid()
      }
    })

    const cleanup = () => {
      const entry = room.clients.get(ws)
      if (!entry) return
      const owned = [...entry.controlledIds]
      room.clients.delete(ws)
      totalConnections = Math.max(0, totalConnections - 1)
      for (const id of owned) {
        if (room.ownerByClientId.get(id) === ws) room.ownerByClientId.delete(id)
      }
      if (owned.length > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, owned, null)
      }
      if (room.clients.size === 0 && !room.destroyed) {
        void room.persistNow()
        room.idleTimer = setTimeout(() => {
          room.idleTimer = null
          if (room.clients.size === 0 && !room.destroyed) room.destroy()
        }, IDLE_TTL_MS)
        room.idleTimer.unref?.()
      }
    }

    ws.on('close', cleanup)
    ws.on('error', cleanup)

    safeSend(ws, encodeSyncStep1(room.doc))
    const existingIds = [...room.awareness.getStates().keys()]
    if (existingIds.length > 0) {
      safeSend(ws, encodeAwarenessMessage(room.awareness, existingIds))
    }
  }

  const heartbeat = setInterval(() => {
    for (const ws of wss.clients) {
      const meta = socketMeta.get(ws)
      if (!meta) continue
      if (!meta.alive) {
        ws.terminate()
        continue
      }
      meta.alive = false
      try { ws.ping() } catch { ws.terminate() }
    }
  }, HEARTBEAT_MS)
  heartbeat.unref?.()

  return {
    attach(server) {
      server.on('upgrade', (req, socket, head) => {
        const parsed = parseDocWsPath(req.url ?? '')
        if (!parsed) return
        socket.on('error', () => { if (!socket.destroyed) socket.destroy() })
        if (closing) {
          abortUpgrade(socket, 503, 'Service Unavailable')
          return
        }
        void authorizeUpgrade(parsed.docId, req, parsed.query)
          .then(async auth => {
            if (!auth) {
              abortUpgrade(socket, 403, 'Forbidden')
              return
            }
            const room = await loadOrCreateRoom(parsed.docId)
            wss.handleUpgrade(req, socket, head, ws => {
              if (closing || room.destroyed) {
                ws.close(1013, 'Server closing')
                return
              }
              handleConnection(ws, room, auth)
            })
          })
          .catch(() => {
            abortUpgrade(socket, 500, 'Internal Server Error')
          })
      })
    },

    evictRoom(docId, reason = 'Document restored — resyncing') {
      const room = rooms.get(docId)
      if (room) room.destroy(4001, reason)
    },

    getStats() {
      return { rooms: rooms.size, connections: totalConnections }
    },

    async close() {
      closing = true
      clearInterval(heartbeat)
      await Promise.all([...rooms.values()].map(room => room.persistNow()))
      for (const room of [...rooms.values()]) room.destroy(1001, 'Server shutting down')
      await new Promise<void>(resolve => wss.close(() => resolve()))
    },
  }
}
