import assert from 'node:assert/strict'
import test from 'node:test'
import Fastify from 'fastify'
import { registerRouteAuthz } from '../backend/auth/routeAuthz.ts'
import { createTestHarness } from './helpers.ts'

test('only these routes are public', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const publicRoutes = harness.folio.registeredRoutes
    .filter(r => r.policy.kind === 'public')
    .map(r => `${r.method} ${r.url}`)
    .sort()
  assert.deepEqual(publicRoutes, [
    'DELETE /api/session',
    'DELETE /mcp',
    'GET /api/health/ready',
    'GET /api/session',
    'GET /health',
    'GET /help',
    'GET /help/*',
    'GET /llms-full.txt',
    'GET /llms.txt',
    'GET /mcp',
    'GET /oauth/callback',
    'GET /oauth/login',
    'POST /api/session/password',
  ])
})

test('an /api route without a declared access policy fails at registration', async t => {
  const harness = await createTestHarness()
  t.after(() => harness.close())
  const app = Fastify()
  t.after(() => app.close())
  registerRouteAuthz(app, harness.folio.authn, '')
  assert.throws(() => app.get('/api/accidental-leak', async () => ({ leaked: true })), /must declare config: routeAccess/)
})
