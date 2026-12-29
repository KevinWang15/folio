import {
  isCompatiblePluginApiVersion,
  PLUGIN_API_VERSION,
  PLUGINS_ACTIVE_STORAGE_KEY,
  PLUGINS_BROADCAST_CHANNEL,
  validatePluginManifest,
  type DiscoveredHookFile,
  type PluginManifest,
} from '#shared/plugins.ts'
import { extractPluginZip, type ExtractedZipFile } from './zip.ts'

export interface StoredPluginRecord {
  id: string
  manifest: PluginManifest
  hookFiles: DiscoveredHookFile[]
  hasBootHooks: boolean
  enabled: boolean
  order: number
  /** Uncompressed size of the package's files. */
  sizeBytes: number
  installedAt: number
  updatedAt: number
}

const DB_NAME = 'folio_plugins'
const DB_VERSION = 1

let dbPromise: Promise<IDBDatabase> | null = null

function openDb(): Promise<IDBDatabase> {
  if (dbPromise) return dbPromise
  dbPromise = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, DB_VERSION)
    req.onupgradeneeded = () => {
      const db = req.result
      if (!db.objectStoreNames.contains('plugins')) db.createObjectStore('plugins', { keyPath: 'id' })
      if (!db.objectStoreNames.contains('files')) db.createObjectStore('files', { keyPath: 'key' })
      if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv', { keyPath: 'key' })
    }
    req.onsuccess = () => {
      const db = req.result
      db.onclose = () => { dbPromise = null }
      db.onversionchange = () => {
        db.close()
        dbPromise = null
      }
      resolve(db)
    }
    req.onerror = () => {
      dbPromise = null
      reject(req.error)
    }
    req.onblocked = () => {
      dbPromise = null
      reject(new Error('Plugin storage upgrade blocked by another open tab.'))
    }
  })
  return dbPromise
}

function idbReq<T>(req: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  })
}

function broadcastChange(): void {
  try {
    const ch = new BroadcastChannel(PLUGINS_BROADCAST_CHANNEL)
    ch.postMessage({ type: 'changed', ts: Date.now() })
    ch.close()
  } catch { /* ignore */ }
}

export function syncActivePluginsFlag(records: readonly StoredPluginRecord[], notify = true): void {
  const anyActive = records.some(
    r => r.enabled && isCompatiblePluginApiVersion(r.manifest.pluginApiVersion, PLUGIN_API_VERSION),
  )
  try {
    if (anyActive) localStorage.setItem(PLUGINS_ACTIVE_STORAGE_KEY, '1')
    else localStorage.removeItem(PLUGINS_ACTIVE_STORAGE_KEY)
  } catch { /* ignore */ }
  if (notify) broadcastChange()
}

export async function listStoredPlugins(): Promise<StoredPluginRecord[]> {
  const db = await openDb()
  const tx = db.transaction('plugins', 'readonly')
  const all = await idbReq<StoredPluginRecord[]>(tx.objectStore('plugins').getAll())
  return all.sort((a, b) => a.order - b.order || a.installedAt - b.installedAt)
}

export async function getStoredPlugin(id: string): Promise<StoredPluginRecord | undefined> {
  const db = await openDb()
  const tx = db.transaction('plugins', 'readonly')
  return idbReq<StoredPluginRecord | undefined>(tx.objectStore('plugins').get(id))
}

export async function getStoredPluginFiles(pluginId: string): Promise<Map<string, ExtractedZipFile>> {
  const db = await openDb()
  const tx = db.transaction('files', 'readonly')
  const prefix = `${pluginId}:`
  const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`)
  const rows = await idbReq<Array<{ key: string; path: string; bytes: Uint8Array<ArrayBuffer>; mime: string }>>(
    tx.objectStore('files').getAll(range),
  )
  return new Map(rows.map(r => [r.path, { path: r.path, bytes: r.bytes, mime: r.mime }]))
}

export async function getStoredPluginFile(pluginId: string, path: string): Promise<ExtractedZipFile | undefined> {
  const db = await openDb()
  const row = await idbReq<{ path: string; bytes: Uint8Array<ArrayBuffer>; mime: string } | undefined>(
    db.transaction('files', 'readonly').objectStore('files').get(`${pluginId}:${path}`),
  )
  return row && { path: row.path, bytes: row.bytes, mime: row.mime }
}

export async function installPluginZip(file: File | ArrayBuffer): Promise<{
  record: StoredPluginRecord
  previousRecord?: StoredPluginRecord
  upgraded: boolean
  files: Map<string, ExtractedZipFile>
}> {
  const buffer = file instanceof ArrayBuffer ? file : await file.arrayBuffer()
  const files = await extractPluginZip(buffer)
  const manifestFile = files.get('manifest.json')
  if (!manifestFile) throw new Error('Plugin ZIP is missing manifest.json.')

  let parsedRaw: unknown
  try {
    parsedRaw = JSON.parse(new TextDecoder('utf-8').decode(manifestFile.bytes))
  } catch {
    throw new Error('manifest.json is not valid JSON.')
  }

  const validation = validatePluginManifest(parsedRaw, new Set(files.keys()), PLUGIN_API_VERSION)
  if (!validation.ok) throw new Error(validation.message)

  const existing = await listStoredPlugins()
  const previous = existing.find(p => p.id === validation.manifest.id)
  const now = Date.now()
  const record: StoredPluginRecord = {
    id: validation.manifest.id,
    manifest: validation.manifest,
    hookFiles: validation.hookFiles,
    hasBootHooks: validation.hasBootHooks,
    enabled: previous ? previous.enabled : true,
    order: previous ? previous.order : existing.length,
    sizeBytes: [...files.values()].reduce((sum, item) => sum + item.bytes.byteLength, 0),
    installedAt: previous ? previous.installedAt : now,
    updatedAt: now,
  }

  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['plugins', 'files'], 'readwrite')
    tx.objectStore('plugins').put(record)
    const filesStore = tx.objectStore('files')
    const prefix = `${record.id}:`
    const clearReq = filesStore.openCursor(IDBKeyRange.bound(prefix, `${prefix}\uffff`))
    clearReq.onsuccess = () => {
      const cursor = clearReq.result
      if (cursor) {
        cursor.delete()
        cursor.continue()
      } else {
        for (const item of files.values()) {
          filesStore.put({ key: `${record.id}:${item.path}`, path: item.path, bytes: item.bytes, mime: item.mime })
        }
      }
    }
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })

  syncActivePluginsFlag(await listStoredPlugins(), true)
  return { record, previousRecord: previous, upgraded: Boolean(previous), files }
}

export async function setStoredPluginEnabled(id: string, enabled: boolean): Promise<StoredPluginRecord | undefined> {
  const existing = await getStoredPlugin(id)
  if (!existing) return undefined
  const updated: StoredPluginRecord = { ...existing, enabled, updatedAt: Date.now() }
  const db = await openDb()
  const tx = db.transaction('plugins', 'readwrite')
  await idbReq(tx.objectStore('plugins').put(updated))
  syncActivePluginsFlag(await listStoredPlugins(), true)
  return updated
}

export async function reorderStoredPlugins(orderedIds: readonly string[]): Promise<StoredPluginRecord[]> {
  const all = await listStoredPlugins()
  const orderMap = new Map(orderedIds.map((id, idx) => [id, idx]))
  const now = Date.now()
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('plugins', 'readwrite')
    const store = tx.objectStore('plugins')
    all.forEach((rec, idx) => {
      const nextOrder = orderMap.get(rec.id) ?? orderedIds.length + idx
      store.put(nextOrder === rec.order ? rec : { ...rec, order: nextOrder, updatedAt: now })
    })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const next = await listStoredPlugins()
  syncActivePluginsFlag(next, true)
  return next
}

export async function uninstallStoredPlugin(id: string): Promise<void> {
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction(['plugins', 'files', 'kv'], 'readwrite')
    tx.objectStore('plugins').delete(id)
    const prefix = `${id}:`
    const range = IDBKeyRange.bound(prefix, `${prefix}\uffff`)
    tx.objectStore('files').delete(range)
    tx.objectStore('kv').delete(range)
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  syncActivePluginsFlag(await listStoredPlugins(), true)
}

export async function disableAllStoredPlugins(): Promise<StoredPluginRecord[]> {
  const all = await listStoredPlugins()
  const db = await openDb()
  await new Promise<void>((resolve, reject) => {
    const tx = db.transaction('plugins', 'readwrite')
    const store = tx.objectStore('plugins')
    for (const rec of all) store.put({ ...rec, enabled: false, updatedAt: Date.now() })
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const next = await listStoredPlugins()
  syncActivePluginsFlag(next, true)
  return next
}

export async function pluginKvGet<T>(pluginId: string, key: string): Promise<T | undefined> {
  const db = await openDb()
  const row = await idbReq<{ value: T } | undefined>(db.transaction('kv', 'readonly').objectStore('kv').get(`${pluginId}:${key}`))
  return row?.value
}

export async function pluginKvSet(pluginId: string, key: string, value: unknown): Promise<void> {
  const db = await openDb()
  await idbReq(db.transaction('kv', 'readwrite').objectStore('kv').put({ key: `${pluginId}:${key}`, value }))
}

export async function pluginKvDelete(pluginId: string, key: string): Promise<void> {
  const db = await openDb()
  await idbReq(db.transaction('kv', 'readwrite').objectStore('kv').delete(`${pluginId}:${key}`))
}

export async function pluginKvClear(pluginId: string): Promise<void> {
  const db = await openDb()
  const prefix = `${pluginId}:`
  await idbReq(db.transaction('kv', 'readwrite').objectStore('kv').delete(IDBKeyRange.bound(prefix, `${prefix}\uffff`)))
}
