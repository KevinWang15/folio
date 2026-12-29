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

export class ZipExtractError extends Error {
  readonly code: 'invalidZip' | 'unsupportedCompression' | 'corruptFile' | 'tooLarge' | 'tooManyFiles' | 'unsafePath'
  constructor(code: ZipExtractError['code'], message: string) {
    super(message)
    this.code = code
  }
}

const TOO_LARGE = `Plugin ZIP exceeds the ${PLUGIN_MAX_UNCOMPRESSED_BYTES / (1024 * 1024)} MiB uncompressed size limit.`

const MIME_BY_EXT: Record<string, string> = {
  js: 'text/javascript; charset=utf-8',
  mjs: 'text/javascript; charset=utf-8',
  css: 'text/css; charset=utf-8',
  json: 'application/json; charset=utf-8',
  html: 'text/html; charset=utf-8',
  htm: 'text/html; charset=utf-8',
  txt: 'text/plain; charset=utf-8',
  md: 'text/markdown; charset=utf-8',
  svg: 'image/svg+xml',
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  webp: 'image/webp',
  gif: 'image/gif',
  ico: 'image/x-icon',
  woff2: 'font/woff2',
  woff: 'font/woff',
  ttf: 'font/ttf',
  otf: 'font/otf',
  wasm: 'application/wasm',
  mp3: 'audio/mpeg',
  ogg: 'audio/ogg',
  wav: 'audio/wav',
  mp4: 'video/mp4',
  webm: 'video/webm',
}

function inferPluginMime(path: string): string {
  const dot = path.lastIndexOf('.')
  if (dot < 0) return 'application/octet-stream'
  const ext = path.slice(dot + 1).toLowerCase()
  return MIME_BY_EXT[ext] ?? 'application/octet-stream'
}

const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let i = 0; i < 256; i++) {
    let c = i
    for (let k = 0; k < 8; k++) c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[i] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff
  for (let i = 0; i < bytes.length; i++) {
    c = CRC_TABLE[(c ^ bytes[i]!) & 0xff]! ^ (c >>> 8)
  }
  return (c ^ 0xffffffff) >>> 0
}

async function inflateRaw(compressed: Uint8Array<ArrayBuffer>, expectedSize: number): Promise<Uint8Array<ArrayBuffer>> {
  const stream = new Blob([compressed]).stream().pipeThrough(new DecompressionStream('deflate-raw'))
  const reader = stream.getReader()
  const chunks: Uint8Array[] = []
  let total = 0
  while (true) {
    const { done, value } = await reader.read()
    if (done) break
    total += value.byteLength
    if (total > PLUGIN_MAX_UNCOMPRESSED_BYTES || (expectedSize > 0 && total > expectedSize + 64)) {
      await reader.cancel().catch(() => undefined)
      throw new ZipExtractError('tooLarge', TOO_LARGE)
    }
    chunks.push(value)
  }
  const out = new Uint8Array(new ArrayBuffer(total))
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.byteLength
  }
  return out
}

const SIG_EOCD = 0x06054b50
const SIG_CENTRAL = 0x02014b50
const SIG_LOCAL = 0x04034b50

/**
 * Extracts a standard ZIP archive (Stored method 0 or Deflate method 8) client-side
 * with streaming byte-cap protection against ZIP bombs, CRC-32 verification,
 * ZIP64/encryption rejection, macOS junk filtering, and path traversal checks.
 */
export async function extractPluginZip(buffer: ArrayBuffer): Promise<Map<string, ExtractedZipFile>> {
  const bytes = new Uint8Array(buffer)
  const view = new DataView(buffer)
  if (bytes.byteLength < 22) {
    throw new ZipExtractError('invalidZip', 'File is too small to be a valid ZIP archive.')
  }

  const minPos = Math.max(0, bytes.byteLength - 65_557)
  let eocdPos = -1
  for (let pos = bytes.byteLength - 22; pos >= minPos; pos--) {
    if (view.getUint32(pos, true) === SIG_EOCD) {
      const commentLen = view.getUint16(pos + 20, true)
      if (pos + 22 + commentLen === bytes.byteLength) {
        eocdPos = pos
        break
      }
    }
  }
  if (eocdPos < 0) {
    throw new ZipExtractError('invalidZip', 'Could not find ZIP central directory.')
  }

  const totalEntries = view.getUint16(eocdPos + 10, true)
  const cdSize = view.getUint32(eocdPos + 12, true)
  const cdOffset = view.getUint32(eocdPos + 16, true)
  if (totalEntries === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) {
    throw new ZipExtractError('unsupportedCompression', 'ZIP64 archives are not supported.')
  }
  if (totalEntries > PLUGIN_MAX_FILES * 2 || cdOffset + cdSize > eocdPos) {
    throw new ZipExtractError('invalidZip', 'ZIP central directory bounds are invalid.')
  }

  const decoder = new TextDecoder('utf-8')
  const rawEntries: Array<{ rawName: string; bytes: Uint8Array<ArrayBuffer> }> = []
  let cursor = cdOffset
  let totalUncompressed = 0

  for (let i = 0; i < totalEntries; i++) {
    if (cursor + 46 > cdOffset + cdSize || view.getUint32(cursor, true) !== SIG_CENTRAL) {
      throw new ZipExtractError('invalidZip', 'Corrupt ZIP central directory entry.')
    }
    const flags = view.getUint16(cursor + 8, true)
    const method = view.getUint16(cursor + 10, true)
    const expectedCrc = view.getUint32(cursor + 16, true)
    const compressedSize = view.getUint32(cursor + 20, true)
    const uncompressedSize = view.getUint32(cursor + 24, true)
    const nameLen = view.getUint16(cursor + 28, true)
    const extraLen = view.getUint16(cursor + 30, true)
    const commentLen = view.getUint16(cursor + 32, true)
    const localHeaderOffset = view.getUint32(cursor + 42, true)
    const rawName = decoder.decode(bytes.subarray(cursor + 46, cursor + 46 + nameLen))
    cursor += 46 + nameLen + extraLen + commentLen

    if (
      rawName.endsWith('/')
      || rawName.startsWith('__MACOSX/')
      || rawName.includes('/__MACOSX/')
      || rawName.endsWith('/.DS_Store')
      || rawName === '.DS_Store'
    ) {
      continue
    }
    if ((flags & 0x01) !== 0) {
      throw new ZipExtractError('unsupportedCompression', `Encrypted ZIP entry "${rawName}" is not supported.`)
    }
    if (method === 0 && compressedSize !== uncompressedSize) {
      throw new ZipExtractError('corruptFile', `Invalid stored entry size for "${rawName}".`)
    }
    if (rawEntries.length >= PLUGIN_MAX_FILES) {
      throw new ZipExtractError('tooManyFiles', `Plugin ZIP contains more than ${PLUGIN_MAX_FILES} files.`)
    }

    totalUncompressed += uncompressedSize
    if (totalUncompressed > PLUGIN_MAX_UNCOMPRESSED_BYTES) {
      throw new ZipExtractError('tooLarge', TOO_LARGE)
    }

    if (localHeaderOffset + 30 > bytes.byteLength || view.getUint32(localHeaderOffset, true) !== SIG_LOCAL) {
      throw new ZipExtractError('invalidZip', `Invalid local header for "${rawName}".`)
    }
    const localNameLen = view.getUint16(localHeaderOffset + 26, true)
    const localExtraLen = view.getUint16(localHeaderOffset + 28, true)
    const dataStart = localHeaderOffset + 30 + localNameLen + localExtraLen
    const dataEnd = dataStart + compressedSize
    if (dataEnd > bytes.byteLength) {
      throw new ZipExtractError('invalidZip', `Truncated data for "${rawName}".`)
    }

    const sliceCopy = new Uint8Array(new ArrayBuffer(compressedSize))
    sliceCopy.set(bytes.subarray(dataStart, dataEnd))

    let fileBytes: Uint8Array<ArrayBuffer>
    if (method === 0) {
      fileBytes = sliceCopy
    } else if (method === 8) {
      fileBytes = await inflateRaw(sliceCopy, uncompressedSize)
    } else {
      throw new ZipExtractError('unsupportedCompression', `Unsupported ZIP compression method ${method} on "${rawName}".`)
    }

    if (fileBytes.byteLength !== uncompressedSize || crc32(fileBytes) !== expectedCrc) {
      throw new ZipExtractError('corruptFile', `Checksum mismatch while extracting "${rawName}".`)
    }

    rawEntries.push({ rawName, bytes: fileBytes })
  }

  if (rawEntries.length === 0) {
    throw new ZipExtractError('invalidZip', 'Plugin ZIP contains no files.')
  }

  const normalizedEntries = rawEntries.map(entry => {
    const clean = normalizePluginPath(entry.rawName)
    if (!clean) {
      throw new ZipExtractError('unsafePath', `Unsafe file path "${entry.rawName}" in ZIP archive.`)
    }
    return { path: clean, bytes: entry.bytes }
  })

  const firstSegments = new Set(normalizedEntries.map(e => (e.path.includes('/') ? e.path.split('/', 1)[0] : '')))
  const stripPrefix = firstSegments.size === 1 && !firstSegments.has('') && !normalizedEntries.some(e => e.path === 'manifest.json')
    ? `${[...firstSegments][0]}/`
    : ''

  const files = new Map<string, ExtractedZipFile>()
  for (const entry of normalizedEntries) {
    const finalPath = stripPrefix ? entry.path.slice(stripPrefix.length) : entry.path
    if (!finalPath) continue
    files.set(finalPath, {
      path: finalPath,
      bytes: entry.bytes,
      mime: inferPluginMime(finalPath),
    })
  }
  return files
}

async function deflateRaw(data: Uint8Array): Promise<Uint8Array> {
  const stream = new Blob([data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new CompressionStream('deflate-raw'))
  return new Uint8Array(await new Response(stream).arrayBuffer())
}

/**
 * Builds a ZIP archive from `{ path -> string | Uint8Array }`. Each file is deflated (method 8), unless that
 * wouldn't make it smaller, in which case it is stored as is (method 0).
 */
export async function createZip(entries: Record<string, string | Uint8Array>): Promise<Uint8Array<ArrayBuffer>> {
  const encoder = new TextEncoder()
  const records: Array<{ nameBytes: Uint8Array; method: number; size: number; packed: number; crc: number; offset: number }> = []
  const localParts: Uint8Array[] = []
  let offset = 0

  for (const [path, raw] of Object.entries(entries)) {
    const nameBytes = encoder.encode(path)
    const data = typeof raw === 'string' ? encoder.encode(raw) : raw
    const checksum = crc32(data)
    const deflated = await deflateRaw(data)
    const method = deflated.byteLength < data.byteLength ? 8 : 0
    const body = method === 8 ? deflated : data
    const header = new Uint8Array(30 + nameBytes.length)
    const view = new DataView(header.buffer)
    view.setUint32(0, SIG_LOCAL, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 0x0800, true)
    view.setUint16(8, method, true)
    view.setUint32(14, checksum, true)
    view.setUint32(18, body.byteLength, true)
    view.setUint32(22, data.byteLength, true)
    view.setUint16(26, nameBytes.length, true)
    header.set(nameBytes, 30)

    records.push({ nameBytes, method, size: data.byteLength, packed: body.byteLength, crc: checksum, offset })
    localParts.push(header, body)
    offset += header.byteLength + body.byteLength
  }

  const cdParts: Uint8Array[] = []
  let cdSize = 0
  for (const rec of records) {
    const entry = new Uint8Array(46 + rec.nameBytes.length)
    const view = new DataView(entry.buffer)
    view.setUint32(0, SIG_CENTRAL, true)
    view.setUint16(4, 20, true)
    view.setUint16(6, 20, true)
    view.setUint16(8, 0x0800, true)
    view.setUint16(10, rec.method, true)
    view.setUint32(16, rec.crc, true)
    view.setUint32(20, rec.packed, true)
    view.setUint32(24, rec.size, true)
    view.setUint16(28, rec.nameBytes.length, true)
    view.setUint32(42, rec.offset, true)
    entry.set(rec.nameBytes, 46)
    cdParts.push(entry)
    cdSize += entry.byteLength
  }

  const eocd = new Uint8Array(22)
  const eocdView = new DataView(eocd.buffer)
  eocdView.setUint32(0, SIG_EOCD, true)
  eocdView.setUint16(8, records.length, true)
  eocdView.setUint16(10, records.length, true)
  eocdView.setUint32(12, cdSize, true)
  eocdView.setUint32(16, offset, true)

  const totalLen = offset + cdSize + eocd.byteLength
  const out = new Uint8Array(new ArrayBuffer(totalLen))
  let pos = 0
  for (const part of [...localParts, ...cdParts, eocd]) {
    out.set(part, pos)
    pos += part.byteLength
  }
  return out
}
