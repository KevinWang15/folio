import { navigate, paths, workspace } from '@folio/host'
import { flags, parse } from './parse.js'
import { pathOf } from './filesystem.js'
import { recent as recentRequests } from './requests.js'

const HELP = [
  ['ls [-l] [path]', 'list spaces or pages'],
  ['cd [path]', 'change folder (.. goes up, / is the top)'],
  ['pwd', 'print the current folder'],
  ['tree [path]', 'pages under a folder, two levels deep'],
  ['cat <page>', 'print a page’s Markdown'],
  ['open [page]', 'open a page, or the current one, in Folio'],
  ['grep [-i] [-v] <pattern> [page]', 'lines matching a pattern'],
  ['head / tail [-n N]', 'first or last lines (10 by default)'],
  ['wc [-l|-w]', 'count lines, words and characters'],
  ['sort [-r] / uniq', 'sort lines / drop repeated lines'],
  ['search <words>', 'search Folio'],
  ['recent [n]', 'pages you opened recently'],
  ['new <title>', 'create a page in the current folder'],
  ['requests [n]', 'the last API calls Folio made, with timings'],
  ['echo <text>', 'print text'],
  ['history / clear / whoami / date', ''],
]

function lines(text) {
  return String(text).replace(/\n$/, '').split('\n')
}

/** Runs one command line. `state` holds cwd, history and the filesystem; returns output lines. */
export async function run(line, state) {
  let input = null
  for (const [name, ...args] of parse(line)) {
    const command = COMMANDS[name]
    if (!command) throw new Error(`${name}: command not found. Type help for the list.`)
    input = await command(args, input, state)
  }
  return input ?? []
}

async function pageAt(state, path) {
  const stack = await state.fs.resolve(state.cwd, path)
  const node = stack.at(-1)
  if (node?.kind !== 'page') throw new Error(`${path}: not a page`)
  return node
}

const COMMANDS = {
  help: async () => ['Folio Shell. Spaces are folders and pages hold their sub-pages.', '',
    ...HELP.map(([usage, text]) => text ? `  ${usage.padEnd(34)}${text}` : `  ${usage}`), '',
    'Join commands with |, for example:  ls | grep -i guide | head -3'],

  pwd: async (_args, _input, state) => [pathOf(state.cwd)],

  cd: async ([path = '/'], _input, state) => {
    state.cwd = await state.fs.resolve(state.cwd, path)
    return []
  },

  ls: async (args, _input, state) => {
    const { options, rest } = flags(args)
    const stack = await state.fs.resolve(state.cwd, rest[0] ?? '.')
    const children = await state.fs.children(stack.at(-1))
    if (!options.l) return children.map(child => child.name + (child.kind === 'space' || child.tree?.children.length ? '/' : ''))
    return children.map(child => {
      const kind = child.kind === 'space' ? 'space' : child.tree.docType === 'folder' ? 'folder' : 'page '
      const updated = child.tree ? new Date(child.tree.updatedAt).toLocaleDateString('sv') : '          '
      return `${kind}  ${updated}  ${child.name.padEnd(28)} ${child.title}`
    })
  },

  tree: async ([path = '.'], _input, state) => {
    const stack = await state.fs.resolve(state.cwd, path)
    const out = [pathOf(stack)]
    const walk = async (node, depth, prefix) => {
      if (depth === 2) return
      const children = await state.fs.children(node)
      for (const [i, child] of children.entries()) {
        const last = i === children.length - 1
        out.push(`${prefix}${last ? '└── ' : '├── '}${child.name}`)
        await walk(child, depth + 1, prefix + (last ? '    ' : '│   '))
      }
    }
    await walk(stack.at(-1), 0, '')
    return out
  },

  cat: async ([path], input, state) => {
    if (!path) return input ?? []
    const node = await pageAt(state, path)
    return lines((await workspace.document(node.id)).markdown)
  },

  open: async ([path], _input, state) => {
    const node = path ? await pageAt(state, path) : state.cwd.at(-1)
    if (!node) throw new Error('open: give a page, or cd into one first')
    navigate(node.kind === 'space' ? paths.space(node.id) : paths.doc(node.id))
    return [`Opening ${node.title}…`]
  },

  grep: async (args, input, state) => {
    const { options, rest: [pattern, path] } = flags(args)
    if (!pattern) throw new Error('grep: give a pattern')
    let regex
    try { regex = new RegExp(pattern, options.i ? 'i' : '') } catch { throw new Error(`grep: invalid pattern ${pattern}`) }
    const source = path ? lines((await workspace.document((await pageAt(state, path)).id)).markdown) : input ?? []
    return source.filter(line => regex.test(line) !== Boolean(options.v))
  },

  head: async (args, input) => (input ?? []).slice(0, Number(flags(args, ['n']).options.n ?? 10)),
  tail: async (args, input) => {
    const n = Number(flags(args, ['n']).options.n ?? 10)
    return n > 0 ? (input ?? []).slice(-n) : []
  },

  wc: async (args, input) => {
    const { options } = flags(args)
    const source = input ?? []
    const counts = { l: source.length, w: source.join(' ').split(/\s+/).filter(Boolean).length, c: source.join('\n').length }
    if (options.l) return [String(counts.l)]
    if (options.w) return [String(counts.w)]
    return [`${counts.l} lines  ${counts.w} words  ${counts.c} characters`]
  },

  sort: async (args, input) => {
    const sorted = [...(input ?? [])].sort((a, b) => a.localeCompare(b))
    return flags(args).options.r ? sorted.reverse() : sorted
  },
  uniq: async (_args, input) => (input ?? []).filter((line, i, all) => line !== all[i - 1]),

  search: async (words) => {
    if (!words.length) throw new Error('search: give some words')
    const { hits } = await workspace.search(words.join(' '), { limit: 15 })
    if (!hits.length) return ['No results.']
    return hits.map(hit => `${hit.title}${hit.spaceName ? `  —  ${hit.spaceName}` : ''}`)
  },

  recent: async ([n = '10']) => (await workspace.recent(Number(n) || 10)).map(doc => `${doc.title}  —  ${doc.spaceName}`),

  new: async (words, _input, state) => {
    const title = words.join(' ').trim()
    if (!title) throw new Error('new: give a title')
    const here = state.cwd.at(-1)
    if (!here) throw new Error('new: cd into a space or page first')
    const page = await workspace.createPage({ spaceId: here.spaceId, parentId: here.kind === 'page' ? here.id : null, title })
    state.fs.refresh()
    state.cwd = await state.fs.resolve([], pathOf(state.cwd))
    return [`Created “${page.title}”. Type: open ${state.fs.pages([page], here.spaceId)[0].name}`]
  },

  requests: async ([n = '15']) => {
    const entries = recentRequests(Number(n) || 15)
    if (!entries.length) return ['No requests recorded yet.']
    return entries.map(e => `${String(e.status).padEnd(6)} ${e.method.padEnd(6)} ${`${Math.round(e.ms)} ms`.padStart(8)}  ${e.path}`)
  },

  echo: async args => [args.join(' ')],
  date: async () => [new Date().toString()],
  whoami: async (_args, _input, state) => [state.user ?? 'signed out'],
  history: async (_args, _input, state) => state.history.map((entry, i) => `${String(i + 1).padStart(4)}  ${entry}`),
  clear: async (_args, _input, state) => { state.clear(); return [] },
}

export const COMMAND_NAMES = Object.keys(COMMANDS)
