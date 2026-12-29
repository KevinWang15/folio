import assert from 'node:assert/strict'
import test from 'node:test'
import { createZip, extractPluginZip, ZipExtractError } from '../frontend/plugins/zip.ts'

test('extractPluginZip extracts valid archives, strips wrapper folder, and skips macOS metadata', async () => {
  const zip = await createZip({
    'my-plugin/manifest.json': JSON.stringify({ pluginApiVersion: 1, id: 'acme.demo', name: 'Demo', version: '1.0.0' }),
    'my-plugin/index.js': 'export function activate() {}',
    'my-plugin/.DS_Store': 'junk',
    '__MACOSX/my-plugin/._index.js': 'fork',
  })
  const files = await extractPluginZip(zip.buffer)
  assert.deepEqual([...files.keys()].sort(), ['index.js', 'manifest.json'])
  assert.equal(files.get('index.js')?.mime, 'text/javascript; charset=utf-8')
  assert.equal(new TextDecoder().decode(files.get('index.js')?.bytes), 'export function activate() {}')
})

test('createZip deflates what compresses and stores what does not, and both extract', async () => {
  const text = 'export const words = ' + JSON.stringify('lorem ipsum '.repeat(2000)) + '\n'
  const random = crypto.getRandomValues(new Uint8Array(4096))
  const zip = await createZip({ 'manifest.json': '{}', 'hooks/big.js': text, 'assets/noise.bin': random })
  assert.ok(zip.byteLength < text.length / 4, 'text is deflated')
  const files = await extractPluginZip(zip.buffer)
  assert.equal(new TextDecoder().decode(files.get('hooks/big.js')?.bytes), text)
  assert.deepEqual(files.get('assets/noise.bin')?.bytes, random)
})

test('extractPluginZip detects corrupted CRC-32 checksums', async () => {
  const zip = await createZip({
    'manifest.json': '{"id":"acme.ok"}',
  })
  // Flip one byte in the file content region without updating CRC-32
  const idx = new TextDecoder().decode(zip).indexOf('acme.ok')
  assert.ok(idx > 0)
  zip[idx] = zip[idx]! ^ 0xff
  await assert.rejects(
    () => extractPluginZip(zip.buffer),
    (err: unknown) => err instanceof ZipExtractError && err.code === 'corruptFile',
  )
})

test('extractPluginZip rejects path traversal entries', async () => {
  const zip = await createZip({
    '../escape.js': 'alert(1)',
  })
  await assert.rejects(
    () => extractPluginZip(zip.buffer),
    (err: unknown) => err instanceof ZipExtractError && err.code === 'unsafePath',
  )
})

test('extractPluginZip rejects encrypted ZIP entries and invalid headers', async () => {
  const zip = await createZip({ 'manifest.json': '{}' })
  // Set bit 0 (encrypted) in Central Directory general purpose bit flag
  const view = new DataView(zip.buffer)
  let cdPos = -1
  for (let i = 0; i < zip.length - 4; i++) {
    if (view.getUint32(i, true) === 0x02014b50) {
      cdPos = i
      break
    }
  }
  assert.ok(cdPos > 0)
  view.setUint16(cdPos + 8, 0x0001, true)

  await assert.rejects(
    () => extractPluginZip(zip.buffer),
    (err: unknown) => err instanceof ZipExtractError && err.code === 'unsupportedCompression',
  )

  await assert.rejects(
    () => extractPluginZip(new Uint8Array([1, 2, 3, 4]).buffer),
    (err: unknown) => err instanceof ZipExtractError && err.code === 'invalidZip',
  )
})
