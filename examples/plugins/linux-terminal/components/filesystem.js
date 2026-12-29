import { workspace } from '@folio/host'
import { InMemoryFs } from '../vendor/just-bash.js'
import { MOUNTS, ShellError, createCache, linkedPages, pageAt, pagePath, pageText, pages, spaceByFolder, spaces } from './folio.js'
import { README } from './help.js'
import { safe } from './ansi.js'

const mounts = new Set(MOUNTS.map(([name]) => '/' + name))
const rootOf = path => '/' + path.split('/')[1]
const contents = lines => lines.map(safe).join('\n') + '\n'
const readonly = path => Object.assign(new ShellError(`EROFS: Read-only file system, '${path}'`), { code: 'EROFS' })

export function physical(path, home) {
  const relative = path.startsWith(home + '/') ? path.slice(home.length) : path
  return mounts.has(rootOf(relative)) ? relative : path
}

// The app's address follows the folder you are in: a space's folder is its page in Folio, a page's folder is
// the page, and anything else is Home. Temporary folders never become an address.
export async function toRoute(state) {
  const path = physical(state.cwd, state.home)
  if (path === '/favorites') return '/?tab=favorites'
  const [, root, folder, ...rest] = path.split('/')
  if (root !== 'spaces' || !folder) return '/'
  const space = await spaceByFolder(folder, state.disk.cache).catch(() => null)
  if (!space) return '/'
  if (!rest.length) return `/spaces/${space.id}`
  const at = await pageAt(path, state.disk.cache).catch(() => null)
  return at ? `/docs/${at.page.id}` : `/spaces/${space.id}`
}

/** Where an app address puts you: the folder, and the page to show there, if any. */
export async function fromRoute(location, state) {
  const { cache } = state.disk
  const [, section, id] = location.pathname.split('/')
  if (!section) return { dir: new URLSearchParams(location.search).get('tab') === 'favorites' ? '/favorites' : state.home }
  if (section === 'spaces' && id) {
    const space = (await spaces(cache)).find(item => item.id === id)
    if (!space) throw new ShellError('That space is not one of yours.')
    return { dir: `/spaces/${space.folder}` }
  }
  if (section === 'docs' && id) {
    const doc = await workspace.document(id)
    const at = await pagePath(doc.id, doc.spaceId, cache)
    if (!at) return { dir: state.home, doc }
    // You stand where the page's file is; a page with subpages also has a folder beside it.
    return { dir: at.file.slice(0, at.file.lastIndexOf('/')), doc, file: at.file }
  }
  throw new ShellError(`Folio's ${location.pathname} page has no folder here. Open /plugins?safeMode=1 in the browser to use Folio without plugins.`)
}

// The only backing store is RAM. The raw instance is private to this module.
// The interpreter gets a checked filesystem, including for redirects and cp.
export function createFilesystem(state, version) {
  const { home } = state
  const raw = new InMemoryFs({
    [home + '/README.md']: { content: README, mode: 0o444 },
    '/etc/hostname': 'folio\n',
    '/etc/os-release': `NAME="Folio Linux"\nID=folio\nVERSION_ID="${version}"\n`,
  }, { maxTotalBytes: 16 * 1024 * 1024 })
  raw.mkdirSync('/tmp')
  for (const path of mounts) raw.mkdirSync(path)

  let cache = createCache()
  const loaded = new Set()
  const pending = new Map()
  const deferred = new Map()
  let active = false
  const put = (path, lines) => raw.writeFileSync(path, contents(lines), undefined, { mode: 0o444 })

  // A page's file is empty until something reads it, so listing a space never downloads every page.
  function pageFile(path, id) {
    raw.writeFileSync(path, '', undefined, { mode: 0o444 })
    deferred.set(path, async () => {
      put(path, await pageText(id))
      deferred.delete(path)
    })
  }

  async function fill(key) {
    if (key === '/spaces') {
      for (const space of await spaces(cache)) {
        raw.mkdirSync('/spaces/' + space.folder, { recursive: true })
        await raw.chmod('/spaces/' + space.folder, 0o555)
      }
      return
    }
    if (key.startsWith('/spaces/')) {
      const space = await spaceByFolder(key.slice('/spaces/'.length), cache)
      for (const page of await pages(space, cache)) {
        const path = key + '/' + page.path
        if (page.hasChildren) {
          raw.mkdirSync(path, { recursive: true })
          await raw.chmod(path, 0o555)
        }
        if (page.hasFile) pageFile(path + '.md', page.id)
      }
      return
    }
    for (const entry of await linkedPages(key.slice(1), cache)) {
      await load(entry.target)
      await raw.symlink(entry.target, key + '/' + entry.name)
    }
  }

  // What a path needs from Folio: the list of spaces, a space's pages, or a list of links.
  function needs(path) {
    const [, root, folder] = path.split('/')
    if (root === 'spaces') return folder ? ['/spaces', '/spaces/' + folder] : ['/spaces']
    return mounts.has('/' + root) ? ['/' + root] : []
  }

  async function load(path) {
    for (const key of needs(path)) {
      if (loaded.has(key)) continue
      if (!pending.has(key)) pending.set(key, fill(key).then(() => loaded.add(key)).finally(() => pending.delete(key)))
      await pending.get(key)
    }
  }

  // Forgets what was read from Folio under one mount, or under all of them; the next listing reads it again.
  async function invalidate(only) {
    const roots = only ? [only] : [...mounts]
    if (!only) cache = createCache()
    for (const root of roots) {
      for (const key of [...loaded]) if (rootOf(key) === root) loaded.delete(key)
      for (const key of [...deferred.keys()]) if (rootOf(key) === root) deferred.delete(key)
      await raw.rm(root, { recursive: true })
      raw.mkdirSync(root)
      await raw.chmod(root, 0o555)
    }
  }

  async function sync() {
    if (!active) {
      for (const root of mounts) {
        await raw.chmod(root, 0o555)
        await raw.symlink(root, home + root)
      }
      active = true
    }
    if (state.refresh) {
      await invalidate()
      state.refresh = false
    }
  }

  const writable = p => p.startsWith('/tmp/') || (p.startsWith(home + '/') &&
    physical(p, home) === p && p !== home + '/README.md')

  // Resolve only the parent for lstat and unlink. This also finds the correct
  // lazy mount for a path such as /tmp/link-to-spaces/handbook.
  async function directoryEntry(path) {
    if (path === '/') return path
    const split = path.lastIndexOf('/')
    const parent = await raw.realpath(path.slice(0, split) || '/')
    if (!(await raw.stat(parent)).isDirectory) throw new ShellError('Not a directory')
    return raw.resolvePath(parent, path.slice(split + 1))
  }

  async function check(path) {
    if (!writable(path)) throw readonly(path)
    // Check existing ancestors too, e.g. a symlink to /spaces followed by a
    // new filename. A write through that link must stay on the RAM drive.
    let current = path
    while (current !== home && current !== '/tmp' && current !== '/') {
      if (await raw.exists(current)) {
        const target = await raw.realpath(current)
        if (!writable(target)) throw readonly(path)
        return
      }
      current = current.slice(0, current.lastIndexOf('/')) || '/'
    }
  }

  const writes = new Set(['writeFile', 'appendFile', 'mkdir', 'createExclusive', 'chmod', 'utimes', 'mv', 'link'])
  const destinations = new Set(['cp', 'mv', 'link', 'symlink'])
  const reads = new Set(['readFile', 'readFileBytes', 'readFileBuffer', 'cp'])
  const fs = new Proxy(raw, {
    get(target, method) {
      const fn = target[method]
      if (typeof fn !== 'function') return fn
      if (method === 'resolvePath' || method === 'getAllPaths' || method.endsWith('Sync') || method === 'writeFileLazy') {
        return fn.bind(target)
      }
      return async (...args) => {
        if (!active) return fn.apply(target, args)
        if (destinations.has(method)) {
          args[1] = raw.resolvePath('/', args[1])
          await check(args[1])
        }
        if (method === 'symlink') return fn.apply(target, args)
        const logical = raw.resolvePath('/', args[0])
        if (method === 'rm') {
          // Resolve only the parent. Users can unlink their own symlinks to
          // Folio folders, but cannot remove entries through those links.
          if (!writable(logical)) throw readonly(logical)
          const entry = await directoryEntry(logical)
          if (!writable(entry)) throw readonly(logical)
          return raw.rm(entry, args[1])
        }
        if (logical === '/dev/null' && (method === 'writeFile' || method === 'appendFile')) return
        if (writes.has(method)) await check(logical)
        if (method === 'writeFile' || method === 'appendFile') {
          const parent = logical.slice(0, logical.lastIndexOf('/')) || '/'
          const stat = await raw.stat(parent).catch(() => null)
          if (!stat?.isDirectory) throw new ShellError(logical + (stat ? ': Not a directory' : ': No such file or directory'))
        }
        let path = physical(logical, home)
        if (method === 'lstat' || method === 'readlink') path = await directoryEntry(logical)
        if (method.startsWith('readdir') && !mounts.has(rootOf(path))) path = await raw.realpath(path)
        if (mounts.has(rootOf(path)) && (path !== rootOf(path) || method.startsWith('readdir') || reads.has(method))) await load(path)
        if (reads.has(method)) {
          const actual = await raw.realpath(path).catch(() => path)
          if (actual !== path) await load(actual)
          await deferred.get(actual)?.()
          if (method === 'cp' && args[2]?.recursive) {
            for (const [key, get] of deferred) if (key.startsWith(actual + '/')) await get()
          }
        }
        args[0] = path
        return fn.apply(target, args)
      }
    },
  })
  return { fs, load, sync, invalidate, get cache() { return cache } }
}
