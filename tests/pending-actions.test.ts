import assert from 'node:assert/strict'
import test from 'node:test'
import { PendingActions } from '../frontend/lib/pendingActions.ts'
import { newPageKey } from '../frontend/workspace/documentActions.ts'

test('all entry points to a page share one request until both creation and refresh settle', async () => {
  const actions = new PendingActions()
  const key = newPageKey('space')
  const events: boolean[] = []
  const unsubscribe = actions.subscribe(key, () => events.push(actions.has(key)))
  const other = newPageKey('space', 'parent')
  let created!: () => void
  let loaded!: () => void
  const posted = new Promise<void>(resolve => { created = resolve })
  const refreshed = new Promise<void>(resolve => { loaded = resolve })
  let calls = 0
  const create = async () => {
    calls++
    await posted
    await refreshed
  }
  const first = actions.run(key, create, 'sidebar')
  assert.equal(actions.has(key), true)
  await actions.run(newPageKey('space'), create, 'topbar')
  assert.equal(actions.owner(key), 'sidebar')
  created()
  await actions.run(key, create)
  assert.equal(calls, 1)
  assert.equal(actions.has(other), false)
  assert.equal(actions.has(newPageKey('other')), false)
  await actions.run(other, () => { calls++ })
  assert.equal(calls, 2)
  assert.deepEqual(events, [true])
  unsubscribe()
  // A menu may close and reopen while the operation is still in flight.
  assert.equal(actions.has(key), true)
  actions.subscribe(key, () => events.push(actions.has(key)))
  loaded()
  await first
  assert.deepEqual(events, [true, false])
  await actions.run(key, create)
  assert.equal(calls, 3)
})

test('pending actions release the key after a rejection, synchronous throw or cancellation', async () => {
  const actions = new PendingActions()
  const key = 'submit'
  const states: boolean[] = []
  actions.subscribe(key, () => states.push(actions.has(key)))
  await assert.rejects(actions.run(key, () => Promise.reject(new Error('offline'))), /offline/)
  await assert.rejects(actions.run(key, () => { throw new Error('invalid') }), /invalid/)
  await assert.rejects(actions.run(key, () => Promise.reject(new DOMException('cancelled', 'AbortError'))), /cancelled/)
  assert.deepEqual(states, [true, false, true, false])
  assert.equal(actions.has(key), false)
  await actions.run(key, async () => {})
  assert.equal(actions.has(key), false)
})

test('synchronous controls remain immediate and cannot re-enter their own handler', async () => {
  const actions = new PendingActions()
  let runs = 0
  let updates = 0
  actions.subscribe('sync', () => updates++)
  const press = () => actions.run('sync', () => {
    runs++
    void actions.run('sync', () => { runs++ })
  })
  const first = press()
  const second = press()
  assert.equal(runs, 2)
  await Promise.all([first, second])
  assert.equal(updates, 0)
})
