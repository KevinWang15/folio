// folio-plugin.mjs: pack a Folio plugin and test it in a headless browser signed in with a personal access
// token. Built into public/help/files/folio-plugin.mjs by scripts/build-plugin-harness.ts, so the manifest
// checks are Folio's own. Usage and the report format: docs/help/plugins/agents.md.
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import {
  hookLocation,
  PLUGIN_MAX_FILES,
  PLUGIN_MAX_UNCOMPRESSED_BYTES,
  validatePluginManifest,
  type DiscoveredHookFile,
} from '../../shared/plugins.ts'
import { createStoredZip, extractPluginZip } from '../../frontend/plugins/zip.ts'
import { HOST_MODULES as HOST_MODULE_LIST, packageFiles } from './bundle.ts'

const HELP = `folio-plugin: pack a Folio plugin and test it in a headless browser.

  node folio-plugin.mjs pack <dir> [--out plugin.zip]
  node folio-plugin.mjs test <dir|plugin.zip> [--site URL] [--visit /path]... [--theme light|dark|both]
                         [--width 1440] [--height 900] [--full-page] [--settle 1200] [--steps steps.mjs]
                         [--out folio-plugin-report] [--headed]

test signs in with the personal access token in FOLIO_TOKEN (without one it runs signed out) on the site in
--site or FOLIO_SITE. It needs Playwright: npm i -D playwright && npx playwright install chromium, or set
CHROME_PATH to a Chrome or Chromium to use with playwright-core.
Help: <site>/help/plugins/agents`

const HOST_MODULES = new Set(HOST_MODULE_LIST)

function fail(message: string, code = 2): never {
  process.stderr.write(`folio-plugin: ${message}\n`)
  process.exit(code)
}

type Options = Record<string, string | boolean | string[]>

function parseArgs(argv: string[]): { command: string; target: string; options: Options } {
  const [command = '', ...rest] = argv
  const options: Options = { visit: [] }
  let target = ''
  for (let i = 0; i < rest.length; i++) {
    const arg = rest[i]!
    if (!arg.startsWith('--')) { target = arg; continue }
    const name = arg.slice(2)
    if (name === 'full-page' || name === 'headed' || name === 'help') { options[name] = true; continue }
    const value = rest[++i]
    if (value === undefined) fail(`--${name} needs a value`)
    if (name === 'visit') (options.visit as string[]).push(value)
    else options[name] = value
  }
  return { command, target, options }
}

// Names an ES module exports: `export function x`, `export const x`, and `export { a as b }`.
function exportedNames(source: string): string[] {
  const listed = [...source.matchAll(/export\s*\{([^}]*)\}/g)]
    .flatMap(m => m[1]!.split(',').map(part => part.trim().split(/\s+as\s+/).at(-1)!).filter(Boolean))
  const declared = [...source.matchAll(/export\s+(?:async\s+)?(?:function\*?|const|let|var|class)\s+([A-Za-z_$][\w$]*)/g)].map(m => m[1]!)
  return [...listed, ...declared]
}

function importedSpecifiers(source: string): string[] {
  return [...source.matchAll(/(?:\bimport\s*(?:[\w*{}\s,$]+\s*from\s*)?|\bexport\s*[\w*{}\s,$]*\s*from\s*|\bimport\s*\(\s*)(['"])([^'"]+)\1/g)].map(m => m[2]!)
}

/** Folio's checks on a package, plus two Folio only finds at run time: hook file exports and imports. */
function check(files: Record<string, Uint8Array>) {
  const manifestBytes = files['manifest.json']
  if (!manifestBytes) fail('manifest.json is missing')
  let raw: unknown
  try { raw = JSON.parse(new TextDecoder().decode(manifestBytes)) } catch { fail('manifest.json is not valid JSON') }
  const result = validatePluginManifest(raw, new Set(Object.keys(files)))
  if (!result.ok) fail(result.message)
  const count = Object.keys(files).length
  const bytes = Object.values(files).reduce((sum, file) => sum + file.byteLength, 0)
  if (count > PLUGIN_MAX_FILES) fail(`the package has ${count} files; the limit is ${PLUGIN_MAX_FILES}`)
  if (bytes > PLUGIN_MAX_UNCOMPRESSED_BYTES) fail(`the package is ${bytes} bytes; the limit is ${PLUGIN_MAX_UNCOMPRESSED_BYTES}`)
  for (const hookFile of result.hookFiles) {
    const allowed = new Set(hookFile.targets.map(target => hookLocation(target).exportName))
    for (const name of exportedNames(new TextDecoder().decode(files[hookFile.path]))) {
      if (!allowed.has(name)) {
        fail(`${hookFile.path} exports "${name}". A hook file may export only these hooks: ${[...allowed].join(', ')}. Move other exports to another module.`)
      }
    }
  }
  for (const [path, file] of Object.entries(files)) {
    if (!/\.m?js$/.test(path)) continue
    for (const spec of importedSpecifiers(new TextDecoder().decode(file))) {
      if (spec.startsWith('./') || spec.startsWith('../')) {
        const target = new URL(spec, `file:///${path}`).pathname.slice(1)
        if (!files[target]) fail(`${path} imports ${spec}, which is not in the package`)
      } else if (!HOST_MODULES.has(spec) && !/^(https?:|data:|blob:)/.test(spec)) {
        fail(`${path} imports "${spec}". Bundle it, or import only what Folio provides: ${[...HOST_MODULES].join(', ')}`)
      }
    }
  }
  return { manifest: result.manifest, hookFiles: result.hookFiles, count, bytes }
}

async function pack(target: string, out?: string) {
  const dir = resolve(target)
  if (!existsSync(join(dir, 'manifest.json'))) fail(`${dir} has no manifest.json`)
  const files = await packageFiles(dir).catch(error => fail((error as Error).message))
  const { manifest, hookFiles, count, bytes } = check(files)
  const zip = createStoredZip(files)
  const path = resolve(out ?? `${basename(dir)}.zip`)
  writeFileSync(path, zip)
  return {
    zip: path, id: manifest.id, version: manifest.version, files: count, bytes,
    hooks: hookFiles.map((file: DiscoveredHookFile) => file.path),
    sha256: createHash('sha256').update(zip).digest('hex'),
  }
}

async function zipManifest(path: string) {
  // A Buffer may be a view into a larger shared pool; hand the extractor exactly the file's bytes.
  const bytes = readFileSync(path)
  const files = await extractPluginZip(bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength) as ArrayBuffer)
    .catch(error => fail(`${path} is not a plugin ZIP: ${(error as Error).message}`))
  const record: Record<string, Uint8Array> = {}
  for (const [name, file] of files) record[name] = file.bytes
  return check(record).manifest
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Playwright = { chromium: { launch(options: object): Promise<any> } }

async function loadPlaywright(): Promise<Playwright> {
  for (const name of ['playwright', 'playwright-core']) {
    try {
      const resolved = await import(name)
      return (resolved.default ?? resolved) as Playwright
    } catch { /* try the next */ }
  }
  fail('Playwright is not installed. Run: npm i -D playwright && npx playwright install chromium')
}

interface FailedRequest { method: string; url: string; status: number; code?: string; why?: string }
interface PageReport {
  path: string
  theme: string
  screenshot: string
  pageErrors: string[]
  consoleErrors: string[]
  failedRequests: FailedRequest[]
}

const slugOf = (path: string) => path.replace(/^\/+|\/+$/g, '').replace(/[^a-zA-Z0-9]+/g, '-') || 'home'

async function test(target: string, options: Options) {
  const site = String(options.site ?? process.env.FOLIO_SITE ?? '').replace(/\/+$/, '')
  if (!site) fail('give the site with --site or FOLIO_SITE')
  const origin = new URL(site).origin
  const token = process.env.FOLIO_TOKEN
  const outDir = resolve(String(options.out ?? 'folio-plugin-report'))
  mkdirSync(outDir, { recursive: true })
  const zipPath = target.endsWith('.zip') ? resolve(target) : (await pack(target, join(outDir, 'plugin.zip'))).zip
  const manifest = await zipManifest(zipPath)
  const themes = options.theme === 'both' ? ['light', 'dark'] : [String(options.theme ?? 'light')]
  const visits = (options.visit as string[]).length ? options.visit as string[] : ['/']
  const settle = Number(options.settle ?? 1200)
  const viewport = { width: Number(options.width ?? 1440), height: Number(options.height ?? 900) }

  const { chromium } = await loadPlaywright()
  const browser = await chromium.launch({ headless: !options.headed, ...(process.env.CHROME_PATH && { executablePath: process.env.CHROME_PATH }) })
  const context = await browser.newContext({ viewport, colorScheme: themes[0] })
  const problems: string[] = []
  const logs: Array<{ page: string; type: string; text: string }> = []
  let signedInAs: string | null = null

  if (token) {
    const res = await context.request.post(`${site}/api/session/token`, { headers: { authorization: `Bearer ${token}` } })
    if (!res.ok()) fail(`signing in with FOLIO_TOKEN failed: ${res.status()} ${await res.text()}`, 1)
    signedInAs = (await res.json()).user?.username ?? null
  }

  const page = await context.newPage()
  let current: PageReport | null = null
  let stage = 'install'
  page.on('console', (message: { type(): string; text(): string }) => {
    const text = message.text()
    if (text.includes(`[Plugin:${manifest.id}]`) || text.includes(`[Folio plugin ${manifest.id}]`)) logs.push({ page: stage, type: message.type(), text })
    if (message.type() === 'error') current?.consoleErrors.push(text)
  })
  page.on('pageerror', (error: Error) => current?.pageErrors.push(String(error?.stack ?? error)))
  page.on('response', async (response: { url(): string; status(): number; request(): { method(): string }; json(): Promise<{ code?: string; detail?: string }> }) => {
    const url = new URL(response.url())
    if (url.origin !== origin || !url.pathname.startsWith('/api/') || response.status() < 400 || !current) return
    const failed: FailedRequest = { method: response.request().method(), url: url.pathname + url.search, status: response.status() }
    const body = await response.json().catch(() => null)
    if (body?.code) failed.code = body.code
    if (body?.code === 'missingPermission') failed.why = `the token lacks ${body.detail} (add it at ${site}/settings/tokens)`
    else if (body?.code === 'signInRequired') failed.why = 'not signed in: set FOLIO_TOKEN'
    else if (body?.code === 'sessionRequired') failed.why = 'only your own browser session can do this, not a token'
    current.failedRequests.push(failed)
  })

  const readCard = () => page.evaluate((id: string) => {
    const card = document.querySelector(`[data-plugin-id="${CSS.escape(id)}"]`)
    if (!card) return null
    const texts = (selector: string) => [...card.querySelectorAll(selector)].map(el => el.textContent?.trim() ?? '').filter(Boolean)
    return {
      status: card.getAttribute('data-plugin-status'),
      error: texts('[data-plugin-error]')[0] ?? null,
      notes: texts('[data-plugin-warning]'),
      hooks: texts('[data-plugin-hook]'),
    }
  }, manifest.id)

  // Install through the Plugins page, as a person would, then reload so boot hooks run.
  await page.goto(`${site}/plugins`)
  await page.setInputFiles('[data-plugins-page] input[type="file"]', zipPath)
  await page.waitForSelector(`[data-plugin-id="${manifest.id}"][data-plugin-status]`, { timeout: 20_000 })
    .catch(() => fail('the plugin did not appear on /plugins after installing it', 1))
  await page.reload()
  await page.waitForLoadState('networkidle').catch(() => undefined)

  const setTheme = async (theme: string) => {
    await page.emulateMedia({ colorScheme: theme })
    await page.evaluate((t: string) => {
      document.documentElement.setAttribute('data-fl-theme', t)
      document.documentElement.setAttribute('data-mdw-theme', t)
    }, theme)
  }
  const pages: PageReport[] = []
  const shot = async (name: string) => {
    const file = join(outDir, `${name}.png`)
    await page.screenshot({ path: file, fullPage: Boolean(options['full-page']) })
    return file
  }

  for (const path of visits) {
    for (const theme of themes) {
      stage = path
      current = { path, theme, screenshot: '', pageErrors: [], consoleErrors: [], failedRequests: [] }
      pages.push(current)
      await page.goto(site + path)
      await page.waitForLoadState('networkidle').catch(() => undefined)
      await setTheme(theme)
      await page.waitForTimeout(settle)
      current.screenshot = await shot(`${slugOf(path)}-${theme}`)
    }
  }

  if (options.steps) {
    stage = 'steps'
    current = { path: 'steps', theme: themes[0]!, screenshot: '', pageErrors: [], consoleErrors: [], failedRequests: [] }
    pages.push(current)
    const steps = await import(pathToFileURL(resolve(String(options.steps))).href)
    try {
      await (steps.default ?? steps.steps)({ page, site, shot, setTheme })
    } catch (error) {
      problems.push(`steps failed: ${(error as Error).message}`)
    }
  }

  current = null
  stage = 'plugins'
  await page.goto(`${site}/plugins`)
  await page.waitForSelector(`[data-plugin-id="${manifest.id}"]`, { timeout: 10_000 }).catch(() => undefined)
  const card = await readCard()
  await browser.close()

  const plugin = {
    id: manifest.id, name: manifest.name, version: manifest.version,
    status: card?.status ?? 'missing', error: card?.error ?? null, notes: card?.notes ?? [], hooks: card?.hooks ?? [],
  }
  const STATES: Record<string, string> = {
    error: 'failed', conflict: 'on hold: another plugin already replaces a hook it replaces', disabled: 'turned off',
    incompatible: 'incompatible with this Folio', safeMode: 'paused by safe mode', missing: 'missing from /plugins after installing',
  }
  if (plugin.status !== 'active') problems.push(`the plugin is ${STATES[plugin.status] ?? plugin.status}${plugin.error ? `: ${plugin.error}` : ''}`)
  for (const note of plugin.notes) problems.push(note)
  for (const report of pages) {
    for (const error of report.pageErrors) problems.push(`${report.path} (${report.theme}) threw: ${error.split('\n')[0]}`)
  }
  const report = { site, signedInAs, plugin, pages, logs, problems, ok: problems.length === 0 }
  writeFileSync(join(outDir, 'report.json'), JSON.stringify(report, null, 2) + '\n')
  return report
}

const { command, target, options } = parseArgs(process.argv.slice(2))
if (options.help || !command || command === '--help' || command === '-h' || command === 'help') {
  process.stdout.write(HELP + '\n')
} else if (command === 'pack') {
  if (!target) fail('give the plugin folder: folio-plugin.mjs pack <dir>')
  process.stdout.write(JSON.stringify(await pack(target, options.out as string | undefined), null, 2) + '\n')
} else if (command === 'test') {
  if (!target) fail('give the plugin folder or ZIP: folio-plugin.mjs test <dir|zip>')
  const report = await test(target, options)
  process.stdout.write(JSON.stringify(report, null, 2) + '\n')
  process.exit(report.ok ? 0 : 1)
} else {
  fail(`unknown command "${command}"\n\n${HELP}`)
}
