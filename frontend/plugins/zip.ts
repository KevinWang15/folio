import {
  normalizePluginPath,
  PLUGIN_MAX_FILES,
  PLUGIN_MAX_UNCOMPRESSED_BYTES,
} from '#shared/plugins.ts'

export interface ExtractedZipFile {
  path: string
  bytes: Uint8Array<ArrayBuffer>
  mime: string
}

const MIME_BY_EXT: Record<string, string> = {
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
}

function guessMime(path: string): string {
  const dot = path.lastIndexOf('.')
  return dot >= 0 ? (MIME_BY_EXT[path.slice(dot).toLowerCase()] ?? 'application/octet-stream') : 'application/octet-stream'
}

async function inflateRaw(compressed: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>> {
  const ds = new DecompressionStream('deflate-raw')
  const writer = ds.writable.getWriter()
  void writer.write(compressed).then(() => writer.close())
  const buf = await new Response(ds.readable).arrayBuffer()
  return new Uint8Array(buf)
}

/**
 * Minimal pure-browser ZIP extractor supporting STORE (0) and DEFLATE (8) entries,
 * enforcing file count, uncompressed byte cap, and path traversal rejection.
 */
export async function extractPluginZip(buffer: ArrayBuffer): Promise<Map<string, ExtractedZipFile>> {
  const view = new DataView(buffer)
  const bytes = new Uint8Array(buffer)
  const decoder = new TextDecoder('utf-8')

  // Locate End of Central Directory (EOCD) signature 0x06054b50
  let eocdOffset = -1
  const minOffset = Math.max(0, bytes.length - 65_557)
  for (let i = bytes.length - 22; i >= minOffset; i--) {
    if (view.getUint32(i, true) === 0x06054b50) {
      eocdOffset = i
      break
    }
  }
  if (eocdOffset < 0) throw new Error('Invalid ZIP archive: missing central directory.')

  const totalEntries = view.getUint16(eocdOffset + 10, true)
  const cdOffset = view.getUint32(eocdOffset + 16, true)
  if (totalEntries > PLUGIN_MAX_FILES) {
    throw new Error(`Plugin ZIP exceeds maximum file limit (${PLUGIN_MAX_FILES}).`)
  }

  const rawEntries: Array<{ rawPath: string; method: number; compressedSize: number; uncompressedSize: number; localHeaderOffset: number }> = []
  let ptr = cdOffset
  let totalUncompressed = 0

  for (let idx = 0; idx < totalEntries; idx++) {
    if (view.getUint32(ptr, true) !== 0x02014b50) throw new Error('Corrupt ZIP central directory entry.')
    const method = view.getUint16(ptr + 10, true)
    const compressedSize = view.getUint32(ptr + 20, true)
    const uncompressedSize = view.getUint32(ptr + 24, true)
    const nameLen = view.getUint16(ptr + 28, true)
    const extraLen = view.getUint16(ptr + 30, true)
    const commentLen = view.getUint16(ptr + 32, true)
    const localHeaderOffset = view.getUint32(ptr + 42, true)
    const rawPath = decoder.decode(bytes.subarray(ptr + 46, ptr + 46 + nameLen))
    ptr += 46 + nameLen + extraLen + commentLen

    if (rawPath.endsWith('/') || rawPath.startsWith('__MACOSX/')) continue
    totalUncompressed += uncompressedSize
    if (totalUncompressed > PLUGIN_MAX_UNCOMPRESSED_BYTES) {
      throw new Error('Plugin ZIP exceeds maximum uncompressed size (25 MiB).')
    }
    rawEntries.push({ rawPath, method, compressedSize, uncompressedSize, localHeaderOffset })
  }

  // Strip a single shared root folder wrapper if every entry is nested inside one directory
  const firstSegments = new Set(rawEntries.map(e => e.rawPath.split('/')[0]))
  const stripPrefix = firstSegments.size === 1 && rawEntries.every(e => e.rawPath.includes('/'))
    ? `${[...firstSegments][0]}/`
    : ''

  const files = new Map<string, ExtractedZipFile>()
  for (const entry of rawEntries) {
    const trimmed = stripPrefix && entry.rawPath.startsWith(stripPrefix)
      ? entry.rawPath.slice(stripPrefix.length)
      : entry.rawPath
    const normalized = normalizePluginPath(trimmed)
    if (!normalized) throw new Error(`Unsafe path in plugin ZIP: ${entry.rawPath}`)

    const lh = entry.localHeaderOffset
    if (view.getUint32(lh, true) !== 0x04034b50) throw new Error('Corrupt ZIP local file header.')
    const lhNameLen = view.getUint16(lh + 26, true)
    const lhExtraLen = view.getUint16(lh + 28, true)
    const dataStart = lh + 30 + lhNameLen + lhExtraLen
    const slice = bytes.slice(dataStart, dataStart + entry.compressedSize)

    let out: Uint8Array<ArrayBuffer>
    if (entry.method === 0) {
      out = slice
    } else if (entry.method === 8) {
      out = await inflateRaw(slice)
    } else {
      throw new Error(`Unsupported ZIP compression method (${entry.method}) for ${normalized}.`)
    }
    files.set(normalized, { path: normalized, bytes: out, mime: guessMime(normalized) })
  }
  return files
}
