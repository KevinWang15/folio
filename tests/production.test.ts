import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { copyFile, cp, mkdir, mkdtemp, readdir, readFile, rm, symlink } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import test from 'node:test'
import pg from 'pg'

const projectRoot = fileURLToPath(new URL('../', import.meta.url))
const BASE_DB_URL =
  process.env.TEST_DATABASE_URL
  ?? process.env.DATABASE_URL
  ?? 'postgresql://folio:folio@127.0.0.1:5433/folio'

test('relocated production dist/ bundle runs without source files, serves static SPA & health, hides maps, and exits cleanly on SIGTERM', { timeout: 60_000 }, async t => {
  const distDir = join(projectRoot, 'dist')
  assert.ok(existsSync(join(distDir, 'server/server.js')), 'Run npm run build before running production.test.ts')
  assert.ok(existsSync(join(distDir, 'client/index.html')), 'Run npm run build before running production.test.ts')

  const dbName = `folio_prod_${randomBytes(5).toString('hex')}`
  const adminUrl = new URL(BASE_DB_URL)
  const adminPool = new pg.Pool({ connectionString: adminUrl.toString() })
  await adminPool.query(`CREATE DATABASE "${dbName}"`)
  await adminPool.end()

  const testUrl = new URL(BASE_DB_URL)
  testUrl.pathname = `/${dbName}`

  const releaseRoot = await mkdtemp(join(tmpdir(), 'folio-prod-release-'))
  const attachmentsDir = join(releaseRoot, 'attachments')
  await mkdir(attachmentsDir, { recursive: true })
  await cp(distDir, join(releaseRoot, 'dist'), { recursive: true })
  await copyFile(join(projectRoot, 'package.json'), join(releaseRoot, 'package.json'))
  await symlink(join(projectRoot, 'node_modules'), join(releaseRoot, 'node_modules'), 'junction')

  const env: NodeJS.ProcessEnv = {
    PATH: process.env.PATH,
    NODE_ENV: 'production',
    PORT: '0',
    HOST: '127.0.0.1',
    DATABASE_URL: testUrl.toString(),
    ATTACHMENTS_DIR: attachmentsDir,
    APP_COMMIT: 'prod-smoke-sha',
  }

  const entry = join(releaseRoot, 'dist/server/server.js')
  const child = spawn(process.execPath, ['--enable-source-maps', entry], {
    cwd: releaseRoot,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const completion = once(child, 'close')
  let output = ''
  child.stdout.on('data', chunk => { output += String(chunk) })
  child.stderr.on('data', chunk => { output += String(chunk) })
  let closed = false
  child.on('close', () => { closed = true })

  t.after(async () => {
    if (!closed) {
      child.kill('SIGTERM')
      const timer = setTimeout(() => child.kill('SIGKILL'), 5_000)
      try { await completion } finally { clearTimeout(timer) }
    }
    await rm(releaseRoot, { recursive: true, force: true })
    const dropPool = new pg.Pool({ connectionString: adminUrl.toString() })
    await dropPool.query(`DROP DATABASE IF EXISTS "${dbName}" WITH (FORCE)`)
    await dropPool.end()
  })

  const deadline = Date.now() + 15_000
  const readyPattern = /^Server listening at (http:\/\/[^\s]+)$/m
  while (!readyPattern.test(output) && !closed && Date.now() < deadline) {
    await delay(50)
  }
  const address = output.match(readyPattern)?.[1]
  assert.ok(address, `Server failed to start:\n${output}`)

  const req = (path: string) => fetch(`${address}${path}`, { signal: AbortSignal.timeout(5_000) })

  // 1. Liveness & Readiness
  const health = await req('/health')
  assert.equal(health.status, 200)
  assert.equal(health.headers.get('x-app-commit'), 'prod-smoke-sha')
  const healthBody = await health.json() as { status: string; commit: string }
  assert.equal(healthBody.status, 'ok')
  assert.equal(healthBody.commit, 'prod-smoke-sha')

  const ready = await req('/api/health/ready')
  assert.equal(ready.status, 200)
  assert.equal((await ready.json() as { status: string }).status, 'ready')

  // 2. SPA HTML + immutable hashed JS/CSS assets + no-cache HTML + noindex on /login & /plugins
  const home = await req('/')
  assert.equal(home.status, 200)
  assert.match(home.headers.get('content-type') ?? '', /text\/html/)
  assert.equal(home.headers.get('cache-control'), 'no-cache')
  assert.equal(home.headers.get('x-content-type-options'), 'nosniff')
  assert.ok(home.headers.get('content-security-policy'))

  const html = await home.text()
  const assets = [...html.matchAll(/(?:src|href)="(\/assets\/[^"\s]+)"/g)].map(m => m[1]!)
  assert.ok(assets.some(a => a.endsWith('.js')))
  // Plugins select stock CSS at boot and routes can import their own styles.
  // Exercise every emitted script and stylesheet, including lazy chunks.
  const chunks = (await readdir(join(releaseRoot, 'dist/client/assets')))
    .filter(file => /\.(css|js)$/.test(file)).map(file => '/assets/' + file)
  assert.ok(chunks.some(file => file.endsWith('.css')))
  for (const asset of new Set([...assets, ...chunks])) {
    const res = await req(asset)
    assert.equal(res.status, 200, `Asset ${asset} should be served`)
    assert.match(res.headers.get('cache-control') ?? '', /immutable/)
    if (asset.endsWith('.css')) assert.match(res.headers.get('content-type') ?? '', /^text\/css/)
    if (asset.endsWith('.js')) assert.match(res.headers.get('content-type') ?? '', /javascript/)
    assert.ok((await res.arrayBuffer()).byteLength > 0, `Empty asset ${asset}`)
  }

  // Every file Help offers for download is served as is, among them each example plugin's ZIP.
  const helpPages = await readdir(join(projectRoot, 'docs/help/plugins'))
  const offered = new Set<string>()
  for (const page of helpPages.filter(name => name.endsWith('.md'))) {
    const text = await readFile(join(projectRoot, 'docs/help/plugins', page), 'utf8')
    for (const [, href] of text.matchAll(/\]\((\/help\/files\/[^)\s]+)\)/g)) offered.add(href!)
  }
  assert.ok([...offered].filter(href => href.endsWith('.zip')).length >= 3, 'the examples page links every example ZIP')
  for (const href of offered) {
    const res = await req(href)
    assert.equal(res.status, 200, `Help download ${href} should be served`)
    assert.ok((await res.arrayBuffer()).byteLength > 0, `Empty download ${href}`)
  }

  const loginPage = await req('/login')
  assert.equal(loginPage.status, 200)
  assert.equal(loginPage.headers.get('x-robots-tag'), 'noindex, nofollow')

  // 3. Missing API/assets and server source maps return 404
  for (const missing of ['/api/missing', '/assets/missing.js', '/server/server.js.map']) {
    const res = await req(missing)
    assert.equal(res.status, 404, `Expected 404 for ${missing}`)
  }

  // 4. Graceful SIGTERM exit
  child.kill('SIGTERM')
  const result = await Promise.race([completion, delay(5_000, 'timeout' as const, { ref: false })])
  assert.notEqual(result, 'timeout', 'Production server must shut down cleanly on SIGTERM')
  assert.equal((result as [number | null, NodeJS.Signals | null])[0], 0, output)
})
