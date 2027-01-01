import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { test } from 'node:test'
import { Native } from '../src/native.mjs'

/** What a native part would give as --native-pipe: a named pipe on Windows, a Unix socket elsewhere. */
function address() {
  if (process.platform === 'win32') return { at: `\\\\.\\pipe\\folio-shell-test-${process.pid}`, done: () => {} }
  const dir = mkdtempSync(path.join(os.tmpdir(), 'folio-shell-test-'))
  return { at: path.join(dir, 'folio.sock'), done: () => rmSync(dir, { recursive: true, force: true }) }
}

test('replies find their requests, and events arrive between them', async () => {
  const { at, done } = address()
  const server = net.createServer(socket => {
    socket.setEncoding('utf8')
    let buffer = ''
    socket.on('data', chunk => {
      buffer += chunk
      for (let i; (i = buffer.indexOf('\n')) >= 0;) {
        const { id, method } = JSON.parse(buffer.slice(0, i))
        buffer = buffer.slice(i + 1)
        // An event first, then the reply, in two writes split mid-line.
        const out = `${JSON.stringify({ event: 'open', path: '/docs/1' })}\n${JSON.stringify(method === 'bad' ? { id, error: 'no' } : { id, result: { method } })}\n`
        socket.write(out.slice(0, 7))
        setTimeout(() => socket.write(out.slice(7)), 5)
      }
    })
  })
  await new Promise(resolve => server.listen(at, resolve))
  const native = new Native()
  const events = []
  native.on('event', e => events.push(e))
  await native.connect(at)
  assert.deepEqual(await native.call('shell.attach', { pid: 1 }), { method: 'shell.attach' })
  await assert.rejects(native.call('bad'), /no/)
  assert.deepEqual(events.map(e => e.path), ['/docs/1', '/docs/1'])
  const closed = new Promise(resolve => native.once('close', resolve))
  server.close()
  native.close()
  await closed
  assert.ok(!native.connected)
  await assert.rejects(native.call('hello'), /not connected/)
  done()
})
