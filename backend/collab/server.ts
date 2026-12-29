import type { IncomingMessage, Server as HttpServer } from 'node:http'
import type { Duplex } from 'node:stream'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import { WebSocket, WebSocketServer } from 'ws'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'
import { grants } from '#shared/tokens.ts'
import { isUuid } from '#shared/ids.ts'
import type { DocumentRepository } from '../documents/repository.ts'
import { loadRoomDocument, roomMarkdown } from './markdown.ts'
import type { RoomEvent } from '#shared/collab.ts'
import type { Database } from '../db.ts'
import { loadReader, withShareGrant } from '../access/load.ts'
import { grantingBindings, onDocument } from '../access/policy.ts'
import { type Authentication } from '../auth/authentication.ts'
import type { ShareRepository } from '../shares/repository.ts'

const MSG_SYNC = 0
const MSG_AWARENESS = 1
const MAX_AWARENESS_IDS_PER_CLIENT = 4
const MAX_INVALID_FRAMES = 8
const MAX_BUFFERED_BYTES = 2 * 1024 * 1024
const MAX_DOC_BYTES = 4 * 1024 * 1024
const MAX_AWARENESS_BYTES = 32 * 1024
const MAX_ROOMS = 200
const MAX_CLIENTS_PER_ROOM = 50
const MAX_TOTAL_CONNECTIONS = 500
const MAX_CONNECTIONS_PER_IP = 30
const MAX_FRAMES_PER_SECOND = 120
const SAVE_DEBOUNCE_MS = 650
const SAVE_RETRY_MS = 5_000
const IDLE_TTL_MS = 10 * 60_000
const HEARTBEAT_MS = 25_000

export interface CollabHub {
  attach(server: HttpServer): void
  rename(docId: string, title: string): void
  commentsChanged(docId: string): void
  evictRoom(docId: string, reason?: string): void
  evictUser(userId?: string, reason?: string): void
  evictBinding(bindingId: string): void
  evictShare(shareId: string, reason?: string): void
  getStats(): { rooms: number; connections: number }
  close(): Promise<void>
}

interface ClientAuth {
  userId: string | null
  bindingIds: Set<string>
  shareId: string | null
  expiresAt?: Date | null
  canWrite: boolean
  canSuggest: boolean
}

// y-prosemirror suffixes overlapping mark names with the eight-character
// hash of the mark. Match its exact wire format, never an arbitrary prefix.
const insertedMark = /^suggestion_insert(?:--[a-zA-Z0-9+/=]{8})?$/
const deletedMark = /^suggestion_delete(?:--[a-zA-Z0-9+/=]{8})?$/

function canonicalNode(node: unknown): unknown {
  if (node instanceof Y.XmlElement) {
    const attrs = Object.entries(node.getAttributes()).sort(([a], [b]) => a.localeCompare(b))
    return { el: node.nodeName, attrs, children: node.toArray().map(c => canonicalNode(c)) }
  }
  if (node instanceof Y.XmlText) {
    const ops: Array<{ insert: unknown; attrs?: [string, unknown][] }> = []
    for (const op of node.toDelta() as Array<{ insert?: unknown; attributes?: Record<string, unknown> }>) {
      const attrs = op.attributes ?? {}
      if (Object.keys(attrs).some(key => insertedMark.test(key))) continue
      const cleanAttrs = Object.entries(attrs)
        .filter(([k]) => !deletedMark.test(k))
        .sort(([a], [b]) => a.localeCompare(b))
      const prev = ops[ops.length - 1]
      if (
        typeof op.insert === 'string'
        && prev
        && typeof prev.insert === 'string'
        && JSON.stringify(prev.attrs ?? []) === JSON.stringify(cleanAttrs)
      ) {
        prev.insert += op.insert
      } else {
        ops.push({
          insert: typeof op.insert === 'string' ? op.insert : canonicalNode(op.insert),
          ...(cleanAttrs.length > 0 && { attrs: cleanAttrs }),
        })
      }
    }
    return { text: ops }
  }
  if (node instanceof Y.XmlFragment) {
    return { frag: node.toArray().map(c => canonicalNode(c)) }
  }
  return node
}

/** Only the editor fragment travels over Yjs. Discussion changes are authorized HTTP operations. */
export function isAllowedRoomUpdate(
  baseDoc: Y.Doc,
  update: Uint8Array,
  perms: { canSuggest: boolean; canWrite: boolean },
): boolean {
  if (!perms.canWrite && !perms.canSuggest) return false
  // Reject writes to any other top-level collection, including from document writers.
  // Nested items inherit the root of their parent.
  const { structs } = Y.decodeUpdate(update)
  if (structs.some(item => item instanceof Y.Item && typeof item.parent === 'string' && item.parent !== 'prosemirror')) {
    return false
  }
  if (perms.canWrite) return true

  const probe = new Y.Doc()
  try {
    const fragment = probe.getXmlFragment('prosemirror')
    Y.applyUpdate(probe, Y.encodeStateAsUpdate(baseDoc))
    const before = JSON.stringify(canonicalNode(fragment))
    Y.applyUpdate(probe, update)
    // Never defer an unvalidated change until another user's later update.
    if (probe.store.pendingStructs || probe.store.pendingDs) return false
    return before === JSON.stringify(canonicalNode(fragment))
  } catch {
    return false
  } finally {
    probe.destroy()
  }
}

function safeSend(ws: WebSocket, payload: Uint8Array | string): void {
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

function sendEvent(ws: WebSocket, event: RoomEvent) {
  safeSend(ws, JSON.stringify(event))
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

function isOriginAllowed(req: IncomingMessage, siteOrigin: string | undefined, secure: boolean): boolean {
  const origin = req.headers.origin
  // Non-browser WS clients (e.g. integration tests / CLI) omit Origin; browsers always send Origin.
  if (!origin) return true
  if (siteOrigin && origin === siteOrigin) return true
  try {
    const parsed = new URL(origin)
    const proto = secure ? 'https:' : 'http:'
    return req.headers.host !== undefined && parsed.protocol === proto && parsed.host === req.headers.host
  } catch {
    return false
  }
}

function clientIpOf(req: IncomingMessage, trustProxy: boolean): string {
  if (trustProxy) {
    const fwd = req.headers['x-forwarded-for']
    const first = (Array.isArray(fwd) ? fwd[0] : fwd)?.split(',')[0]?.trim()
    if (first) return first
  }
  return req.socket.remoteAddress ?? 'unknown'
}

function readCookieValue(header: string | undefined, name: string): string | undefined {
  if (!header) return undefined
  for (const part of header.split(';')) {
    const eq = part.indexOf('=')
    if (eq < 0) continue
    if (part.slice(0, eq).trim() === name) {
      try {
        return decodeURIComponent(part.slice(eq + 1).trim())
      } catch {
        return undefined
      }
    }
  }
  return undefined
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

function parseDocWsPath(rawUrl: string, basePath: string): { docId: string; query: URLSearchParams } | null {
  try {
    const parsed = new URL(rawUrl, 'http://folio.invalid')
    const pathname = basePath && parsed.pathname.startsWith(basePath)
      ? parsed.pathname.slice(basePath.length)
      : parsed.pathname
    const match = /^\/ws\/docs\/([^/]+)$/.exec(pathname)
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
  saveRoom,
  authn,
  shares,
  site,
  basePath = '',
  secure = false,
  trustProxy = false,
  onError,
}: {
  db: Database
  saveRoom: DocumentRepository['saveRoom']
  authn: Authentication
  shares: ShareRepository
  site?: string
  basePath?: string
  secure?: boolean
  trustProxy?: boolean
  onError?: (err: unknown, message: string) => void
}): CollabHub {
  const siteOrigin = site ? new URL(site).origin : undefined

  interface Room {
    docId: string
    epoch: number
    title: string
    doc: Y.Doc
    awareness: awarenessProtocol.Awareness
    clients: Map<WebSocket, { controlledIds: Set<number>; auth: ClientAuth; ip: string; checkpoint?: { id: number; revision: number } }>
    ownerByClientId: Map<number, WebSocket>
    content: { revision: number; authorId: string | null } | null
    dirty: boolean
    revision: number
    persistInFlight: Promise<void> | null
    approxBytes: number
    saveTimer: ReturnType<typeof setTimeout> | null
    idleTimer: ReturnType<typeof setTimeout> | null
    destroyed: boolean
    armIdleTimer(): void
    persistNow(): Promise<void>
    drainAndPersist(): Promise<void>
    destroy(closeCode?: number, reason?: string): void
  }

  const rooms = new Map<string, Room>()
  const loadingRooms = new Map<string, Promise<Room>>()
  let accessGeneration = 0
  const roomEvictGen = new Map<string, number>()
  const connectionsByIp = new Map<string, number>()
  const socketMeta = new WeakMap<WebSocket, { alive: boolean; invalidFrames: number; windowStart: number; framesInWindow: number }>()
  let totalConnections = 0
  let closing = false

  const wss = new WebSocketServer({
    noServer: true,
    maxPayload: MAX_DOC_BYTES + 64 * 1024,
  })
  wss.on('error', () => undefined)

  function incIp(ip: string): void {
    connectionsByIp.set(ip, (connectionsByIp.get(ip) ?? 0) + 1)
  }

  function decIp(ip: string): void {
    const next = (connectionsByIp.get(ip) ?? 0) - 1
    if (next <= 0) connectionsByIp.delete(ip)
    else connectionsByIp.set(ip, next)
  }

  async function loadOrCreateRoom(docId: string): Promise<Room> {
    const existing = rooms.get(docId)
    if (existing && !existing.destroyed) {
      return existing
    }
    const inflight = loadingRooms.get(docId)
    if (inflight) return inflight

    if (rooms.size + loadingRooms.size >= MAX_ROOMS) {
      throw new Error('MAX_ROOMS_REACHED')
    }

    const startGen = roomEvictGen.get(docId) ?? 0
    const promise = (async (): Promise<Room> => {
      const { rows: [row] } = await db.query<{ yjsState: Buffer | null; yjsEpoch: number; title: string; markdown: string }>(
        'SELECT title, markdown, yjs_state AS "yjsState", yjs_epoch AS "yjsEpoch" FROM documents WHERE id = $1 AND trashed_at IS NULL',
        [docId],
      )
      if (!row) throw new Error('ROOM_DOC_MISSING')
      const doc = loadRoomDocument(row.yjsState, row.markdown)
      const fragment = doc.getXmlFragment('prosemirror')
      const initialBytes = row.yjsState?.byteLength ?? Y.encodeStateAsUpdate(doc).byteLength
      const awareness = new awarenessProtocol.Awareness(doc)
      awareness.setLocalState(null)
      const internal = awareness as unknown as { _checkInterval?: ReturnType<typeof setInterval> }
      if (internal._checkInterval) {
        clearInterval(internal._checkInterval)
        internal._checkInterval = undefined
      }

      const scheduleRetry = () => {
        if (room.saveTimer || room.destroyed) return
        room.saveTimer = setTimeout(() => {
          room.saveTimer = null
          void room.persistNow()
        }, SAVE_RETRY_MS)
        room.saveTimer.unref?.()
      }

      const room: Room = {
        docId,
        epoch: row.yjsEpoch,
        title: row.title,
        content: null,
        doc,
        awareness,
        clients: new Map(),
        ownerByClientId: new Map(),
        dirty: false,
        revision: 0,
        persistInFlight: null,
        approxBytes: initialBytes,
        saveTimer: null,
        idleTimer: null,
        destroyed: false,
        armIdleTimer() {
          if (room.idleTimer || room.destroyed || room.clients.size > 0) return
          room.idleTimer = setTimeout(() => {
            room.idleTimer = null
            if (room.clients.size === 0 && !room.destroyed) {
              if (room.dirty) room.armIdleTimer()
              else room.destroy()
            }
          }, IDLE_TTL_MS)
          room.idleTimer.unref?.()
        },
        persistNow() {
          if (!room.dirty || room.destroyed) return Promise.resolve()
          if (room.persistInFlight) return room.persistInFlight
          const work = Promise.resolve().then(async () => {
            // Both representations must describe the very same revision. Do
            // the capture synchronously before awaiting the database.
            const snapshotRev = room.revision
            try {
              const state = Buffer.from(Y.encodeStateAsUpdate(doc))
              room.approxBytes = state.byteLength
              const content = room.content && { authorId: room.content.authorId, markdown: roomMarkdown(doc) }
              const committed = await saveRoom(docId, { epoch: room.epoch, state, content })
              if (!committed) {
                // Document was restored, overwritten via API, or trashed concurrently: evict stale room without overwriting.
                room.dirty = false
                room.destroy(4001, 'Document updated — resyncing')
                return
              }
              if (room.content && room.content.revision <= snapshotRev) room.content = null
              room.dirty = room.revision !== snapshotRev
              for (const [client, peer] of room.clients) {
                if (peer.checkpoint && peer.checkpoint.revision <= snapshotRev) {
                  sendEvent(client, { type: 'saved', id: peer.checkpoint.id })
                  delete peer.checkpoint
                }
              }
              if (room.dirty && !room.destroyed) scheduleSave()
            } catch (err) {
              for (const [client, peer] of room.clients) {
                if (peer.checkpoint) sendEvent(client, { type: 'save-error', id: peer.checkpoint.id })
              }
              onError?.(err, `Failed to persist Yjs state for document ${docId}`)
              if (!room.destroyed) scheduleRetry()
            } finally {
              room.persistInFlight = null
            }
          })
          room.persistInFlight = work
          return work
        },
        async drainAndPersist() {
          if (room.saveTimer) {
            clearTimeout(room.saveTimer)
            room.saveTimer = null
          }
          if (room.persistInFlight) await room.persistInFlight
          if (room.dirty && !room.destroyed) await room.persistNow()
        },
        destroy(closeCode = 1001, reason = 'Room closed') {
          if (room.destroyed) return
          room.destroyed = true
          if (room.saveTimer) clearTimeout(room.saveTimer)
          if (room.idleTimer) clearTimeout(room.idleTimer)
          room.saveTimer = null
          room.idleTimer = null
          doc.off('update', onDocUpdate)
          awareness.off('update', onAwarenessUpdate)
          for (const [ws, entry] of [...room.clients.entries()]) {
            totalConnections = Math.max(0, totalConnections - 1)
            decIp(entry.ip)
            try { ws.close(closeCode, reason) } catch { /* ignore */ }
          }
          room.clients.clear()
          room.ownerByClientId.clear()
          awareness.destroy()
          doc.destroy()
          if (rooms.get(docId) === room) rooms.delete(docId)
        },
      }

      const scheduleSave = () => {
        if (room.saveTimer || room.destroyed) return
        room.saveTimer = setTimeout(() => {
          room.saveTimer = null
          void room.persistNow()
        }, SAVE_DEBOUNCE_MS)
        room.saveTimer.unref?.()
      }

      const onDocUpdate = (update: Uint8Array, origin: unknown, _doc: Y.Doc, tx: Y.Transaction) => {
        if (room.destroyed) return
        room.dirty = true
        room.revision++
        const auth = origin instanceof WebSocket ? room.clients.get(origin)?.auth : null
        if (auth?.canWrite && Array.from(tx.changedParentTypes.keys()).some(type => Object.is(type, fragment))) {
          room.content = { revision: room.revision, authorId: auth.userId }
        }
        room.approxBytes += update.byteLength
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

      // If an eviction happened while this room was loading pre-bump DB state, discard and reject cleanly.
      if (closing || (roomEvictGen.get(docId) ?? 0) !== startGen) {
        room.destroy(4001, 'Document updated — resyncing')
        throw new Error('ROOM_EVICTED_DURING_LOAD')
      }

      rooms.set(docId, room)
      // Always arm idle cleanup immediately so abandoned upgrades never pin a 0-client room in RAM.
      room.armIdleTimer()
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
    const share = await shares.resume(query.get('shareRef'), name => readCookieValue(req.headers.cookie, name), userId !== null)

    const { rows: [doc] } = await db.query<{ id: string; spaceId: string; orgNodeId: string | null; ownerId: string }>(
      `SELECT d.id, d.space_id AS "spaceId", sp.org_node_id AS "orgNodeId", d.owner_id AS "ownerId"
         FROM documents d
         JOIN spaces sp ON sp.id = d.space_id
        WHERE d.id = $1 AND d.trashed_at IS NULL`,
      [docId],
    )
    if (!doc) return null

    const reader = withShareGrant(await loadReader(db, userId), share, doc)
    const target = onDocument(doc)
    const ctx = { ownerId: doc.ownerId }

    // Track one sufficient grant for each negotiated capability. Removing
    // unrelated grants (including publication) must leave other editors alone.
    const bindingIds = new Set<string>()
    const has = (capability: 'doc.read' | 'doc.review' | 'doc.suggest' | 'doc.comment' | 'doc.write' | 'doc.delete') => {
      const grants = grantingBindings(reader.tree, reader.principal, capability, target, ctx)
      const grant = grants.find(b => b.via.type !== 'anyone') ?? grants[0]
      if (!grant) return false
      bindingIds.add(grant.id)
      return true
    }
    if (!has('doc.read') || !has('doc.review')) return null
    // A session made from a personal access token gets no more than the token allows.
    if (caller?.via === 'token' && !grants(caller.permissions, 'docs:read')) return null
    const tokenMayEdit = caller?.via !== 'token' || grants(caller.permissions, 'docs:write')
    const canSuggest = has('doc.suggest') && tokenMayEdit
    const canWrite = has('doc.write') && tokenMayEdit
    // Revoke the mounted panel's cached controls along with the grants they depend on.
    if (has('doc.comment') && !canWrite) has('doc.delete')

    const used = share && share.coveredIds.has(doc.id)
    return { userId, bindingIds, shareId: used ? share.id : null, expiresAt: used ? share.expiresAt : null, canWrite, canSuggest }
  }

  function handleConnection(ws: WebSocket, room: Room, auth: ClientAuth, ip: string): void {
    if (auth.expiresAt) {
      const expiry = auth.expiresAt.getTime()
      let timer: NodeJS.Timeout
      const expire = () => {
        const remaining = expiry - Date.now()
        if (remaining <= 0) ws.close(4003, 'Share link expired')
        else timer = setTimeout(expire, Math.min(remaining, 2_147_483_647))
      }
      expire()
      ws.once('close', () => clearTimeout(timer))
    }
    ws.binaryType = 'arraybuffer'
    totalConnections += 1
    incIp(ip)
    const meta = { alive: true, invalidFrames: 0, windowStart: Date.now(), framesInWindow: 0 }
    socketMeta.set(ws, meta)

    const controlledIds = new Set<number>()
    room.clients.set(ws, { controlledIds, auth, ip })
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
      if (ws.readyState !== WebSocket.OPEN || closing || room.destroyed) return
      meta.alive = true

      // Per-socket frame rate guard
      const now = Date.now()
      if (now - meta.windowStart >= 1000) {
        meta.windowStart = now
        meta.framesInWindow = 0
      }
      meta.framesInWindow += 1
      if (meta.framesInWindow > MAX_FRAMES_PER_SECOND) {
        ws.close(1008, 'Rate limit exceeded')
        return
      }

      if (!isBinary) {
        // A checkpoint follows all preceding Yjs frames on this socket.
        // Retain only the newest request per peer while a save is pending.
        const peer = room.clients.get(ws)
        const text = rawData.toString()
        if (peer && text.length <= 64 && /^checkpoint:[0-9]{1,15}$/.test(text)) {
          const id = Number(text.slice('checkpoint:'.length))
          if (room.dirty) peer.checkpoint = { id, revision: room.revision }
          else sendEvent(ws, { type: 'saved', id })
        } else recordInvalid()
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
            if (!auth.canWrite && !auth.canSuggest) return
            if (update.byteLength > MAX_DOC_BYTES) {
              ws.close(1009, 'Document update too large')
              return
            }
            // Cumulative doc size cap (re-measures exact compacted state if approx exceeds cap)
            if (room.approxBytes + update.byteLength > MAX_DOC_BYTES) {
              const exact = Y.encodeStateAsUpdate(room.doc).byteLength
              room.approxBytes = exact
              if (exact + update.byteLength > MAX_DOC_BYTES) {
                ws.close(1009, 'Document size limit exceeded')
                return
              }
            }
            if (!isAllowedRoomUpdate(room.doc, update, auth)) {
              // A rejected change must never be acknowledged by a later checkpoint.
              ws.close(4003, 'Change not permitted')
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
      decIp(entry.ip)
      for (const id of owned) {
        if (room.ownerByClientId.get(id) === ws) room.ownerByClientId.delete(id)
      }
      if (owned.length > 0) {
        awarenessProtocol.removeAwarenessStates(room.awareness, owned, null)
      }
      if (room.clients.size === 0 && !room.destroyed) {
        void room.persistNow()
        room.armIdleTimer()
      }
    }

    ws.on('close', cleanup)
    ws.on('error', cleanup)

    safeSend(ws, encodeSyncStep1(room.doc))
    sendEvent(ws, { type: 'title', title: room.title })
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
        const parsed = parseDocWsPath(req.url ?? '', basePath)
        if (!parsed) return
        socket.on('error', () => { if (!socket.destroyed) socket.destroy() })
        if (closing) {
          abortUpgrade(socket, 503, 'Service Unavailable')
          return
        }
        if (!isOriginAllowed(req, siteOrigin, secure)) {
          abortUpgrade(socket, 403, 'Forbidden Origin')
          return
        }
        const ip = clientIpOf(req, trustProxy)
        if (totalConnections >= MAX_TOTAL_CONNECTIONS || (connectionsByIp.get(ip) ?? 0) >= MAX_CONNECTIONS_PER_IP) {
          abortUpgrade(socket, 503, 'Too Many Connections')
          return
        }
        const rawEpoch = parsed.query.get('epoch')
        const clientEpoch = rawEpoch !== null && /^\d+$/.test(rawEpoch) ? Number(rawEpoch) : null

        const generation = accessGeneration
        void authorizeUpgrade(parsed.docId, req, parsed.query)
          .then(async auth => {
            if (socket.destroyed || closing) return
            if (!auth) {
              abortUpgrade(socket, 403, 'Forbidden')
              return
            }
            const room = await loadOrCreateRoom(parsed.docId)
            if (socket.destroyed || closing) return
            if (
              totalConnections >= MAX_TOTAL_CONNECTIONS
              || (connectionsByIp.get(ip) ?? 0) >= MAX_CONNECTIONS_PER_IP
              || room.clients.size >= MAX_CLIENTS_PER_ROOM
            ) {
              abortUpgrade(socket, 503, 'Too Many Connections')
              return
            }
            wss.handleUpgrade(req, socket, head, ws => {
              if (generation !== accessGeneration || (auth.expiresAt && auth.expiresAt.getTime() <= Date.now())) {
                ws.close(1013, 'Access changed during connection. Reconnect to recheck.')
                return
              }
              if (closing || room.destroyed) {
                ws.close(1013, 'Server closing')
                return
              }
              if (clientEpoch !== null && clientEpoch !== room.epoch) {
                ws.close(4001, 'Stale document epoch — resyncing')
                return
              }
              if (
                totalConnections >= MAX_TOTAL_CONNECTIONS
                || (connectionsByIp.get(ip) ?? 0) >= MAX_CONNECTIONS_PER_IP
                || room.clients.size >= MAX_CLIENTS_PER_ROOM
              ) {
                ws.close(1013, 'Server busy')
                return
              }
              handleConnection(ws, room, auth, ip)
            })
          })
          .catch(err => {
            if (socket.destroyed) return
            if (err instanceof Error && err.message === 'MAX_ROOMS_REACHED') {
              abortUpgrade(socket, 503, 'Too Many Active Rooms')
              return
            }
            if (err instanceof Error && (err.message === 'ROOM_DOC_MISSING' || err.message === 'ROOM_EVICTED_DURING_LOAD')) {
              abortUpgrade(socket, 409, 'Document Resync Required')
              return
            }
            onError?.(err, 'Collab WebSocket upgrade failed')
            abortUpgrade(socket, 500, 'Internal Server Error')
          })
      })
    },

    commentsChanged(docId) {
      // No comment bodies or caller-specific permissions on the shared channel.
      const room = rooms.get(docId)
      if (room) for (const ws of room.clients.keys()) sendEvent(ws, { type: 'comments-changed' })
    },

    rename(docId, title) {
      const room = rooms.get(docId)
      if (room) {
        room.title = title
        for (const ws of room.clients.keys()) sendEvent(ws, { type: 'title', title })
      }
    },

    evictRoom(docId, reason = 'Document updated — resyncing') {
      accessGeneration++
      roomEvictGen.set(docId, (roomEvictGen.get(docId) ?? 0) + 1)
      const room = rooms.get(docId)
      if (room) room.destroy(4001, reason)
    },

    evictBinding(bindingId) {
      accessGeneration++
      for (const room of rooms.values()) {
        for (const [ws, entry] of room.clients) {
          if (entry.auth.bindingIds.has(bindingId)) ws.close(4003, 'Access changed')
        }
      }
    },

    evictUser(userId, reason = 'Access changed') {
      accessGeneration++
      for (const room of rooms.values()) {
        for (const [ws, entry] of [...room.clients.entries()]) {
          if (!userId || entry.auth.userId === userId) {
            try { ws.close(4003, reason) } catch { /* ignore */ }
          }
        }
      }
    },

    evictShare(shareId, reason = 'Share link revoked') {
      accessGeneration++
      for (const room of rooms.values()) {
        for (const [ws, entry] of [...room.clients.entries()]) {
          if (entry.auth.shareId === shareId) {
            try { ws.close(4003, reason) } catch { /* ignore */ }
          }
        }
      }
    },

    getStats() {
      return { rooms: rooms.size, connections: totalConnections }
    },

    async close() {
      closing = true
      clearInterval(heartbeat)
      await Promise.all([...rooms.values()].map(room => room.drainAndPersist()))
      for (const room of [...rooms.values()]) room.destroy(1001, 'Server shutting down')
      await new Promise<void>(resolve => wss.close(() => resolve()))
    },
  }
}
