import { workspace } from '@folio/host'
import { Bash, defineCommand, getCommandNames } from '../vendor/just-bash.js'
import { cells, ink, safe } from './ansi.js'
import { createFilesystem } from './filesystem.js'
import { ACCOUNT, EDITOR, HELP, KEYS } from './help.js'
import { ShellError, pageAt, pageFileText, pages, savePageFile, search, spaces } from './folio.js'
import { vimUnavailable } from './vim.js'

const palettes = ['default', 'green', 'amber', 'gray']
const builtins = ['cd', 'export', 'source', 'unset', 'alias', 'exit', 'type', 'test', 'read', 'pushd', 'popd', 'll', 'la']
// These change Folio or your session, so they run only when typed at the prompt, never from a script.
const interactive = ['login', 'logout', 'star', 'unstar']
const accountCommands = [...interactive, 'account']
const editors = ['vim', 'vi', 'view']
const folioCommands = [...accountCommands, ...editors, 'open', 'browse', 'recent', 'search', 'refresh', 'less', 'more', 'keys', 'man',
  'color', 'reboot', 'neofetch', 'uname', 'id', 'del']
const commands = [...new Set([...getCommandNames(), ...builtins, ...folioCommands])].sort()
const output = (stdout = '', stderr = '', exitCode = 0) => ({ stdout, stderr, exitCode, stdoutKind: 'text' })
const fail = (message, code = 1) => output('', message + '\n', code)
const lines = list => list.map(safe).join('\n') + '\n'
const decode = bytes => new TextDecoder().decode(Uint8Array.from(bytes, c => c.charCodeAt(0)))
const quote = value => "'" + value.replaceAll("'", "'\\''") + "'"

// These functions run in the user's shell, so cd, conditionals, pipes and
// redirection retain their ordinary shell semantics. Paths are always data.
const functions = `
shopt -s expand_aliases
help() { if (( $# )); then builtin help "$@" || man "$@"; else folio-help; fi; }
history() { folio-history "$@"; }
logout() { folio-logout "$@"; }
open() {
  local file
  file=$(folio-page "$@") || return 1
  cd -- "$(dirname -- "$file")" && less -- "$file"
}
browse() {
  local choice
  choice=$(folio-pick "$@") || return 1
  if [[ -n "$choice" ]]; then open "$choice"; fi
}
ll() { ls -lah "$@"; }
la() { ls -A "$@"; }
`

// The page a command names: a .md file, or a page's folder, relative to where you are. Links are followed.
async function pageFile(c, name) {
  const path = c.fs.resolvePath(c.cwd, name.replace(/\/$/, ''))
  for (const candidate of [path, path + '.md']) {
    const stat = await c.fs.stat(candidate).catch(() => null)
    if (stat?.isFile && candidate.endsWith('.md')) return c.fs.realpath(candidate)
  }
  throw new ShellError(`${name}: no such page`)
}

// The page you mean: the one named, or the page whose folder you are in.
async function targetPage(state, c, name) {
  const file = name ? await pageFile(c, name) : await c.fs.realpath(c.cwd)
  const at = await pageAt(file, state.disk.cache)
  if (!at) throw new ShellError(name ? `${name}: not a page` : 'Name a page, or cd into the folder of one.')
  return at
}

// Pages to pick from with browse: those under the current folder, or every page from /spaces or home.
async function pagesUnder(state, cwd) {
  const cache = state.disk.cache
  const real = await state.disk.fs.realpath(cwd).catch(() => cwd)
  const [, root, folder, ...rest] = real.split('/')
  const list = root === 'spaces' && folder ? [(await spaces(cache)).find(space => space.folder === folder)].filter(Boolean)
    : await spaces(cache)
  const prefix = rest.length ? rest.join('/') + '/' : ''
  const choices = []
  for (const space of list) {
    for (const page of await pages(space, cache)) {
      if (!page.hasFile || !page.path.startsWith(prefix)) continue
      const file = `/spaces/${space.folder}/${page.path}.md`
      choices.push({ file, name: page.path.split('/').at(-1), label: page.title, detail: `${space.name} / ${page.path}.md`,
        search: `${page.title} ${space.name} ${page.path}`.toLowerCase() })
    }
  }
  return choices
}

// What vim edits: a page (saved back to Folio), a file in ~ or /tmp (saved to the RAM disk), or any other
// file, read-only.
async function editTarget(state, c, arg) {
  const path = c.fs.resolvePath(c.cwd, arg)
  const real = await c.fs.realpath(path).catch(() => path)
  const page = await pageAt(real, state.disk.cache)
  if (page && real.endsWith('.md')) {
    let base = await workspace.document(page.page.id)
    return {
      name: real.split('/').at(-1), text: pageFileText(base), readonly: !base.capabilities.canWrite,
      save: async text => {
        if (!base.capabilities.canWrite) throw new ShellError(`E: You can read ${base.title} but not change it.`)
        const saved = await savePageFile(base.id, text, base)
        if (saved.unchanged) return 'No changes to save.'
        base = { ...base, ...saved }
        state.refresh = true
        return `Saved ${base.title} to Folio.`
      },
    }
  }
  const stat = await c.fs.stat(path).catch(() => null)
  if (stat?.isDirectory) throw new ShellError(`${arg}: is a directory`)
  const text = stat ? await c.fs.readFile(path) : ''
  const name = path.split('/').at(-1) || 'untitled'
  // Writing checks the same rules as any other write: only ~ and /tmp take new text.
  return {
    name, text, readonly: false,
    save: async next => {
      try {
        await c.fs.writeFile(path, next)
      } catch (error) {
        throw new ShellError(error.code === 'EROFS' ? `E: ${arg} is read-only. Write a copy, for example :w /tmp/${name}` : error.message)
      }
      return `Wrote ${arg}.`
    },
  }
}

async function account(state, name, args, c, ctx) {
  const user = ctx.session?.user
  if (name === 'account') {
    if (!user) return 'Not signed in. Type login.'
    return [`${user.name} (@${user.username})`, user.email ?? '', 'Signed in to Folio.'].filter(Boolean).join('\n')
  }
  if (name === 'login') {
    if (user) return `Already signed in as @${user.username}.`
    ctx.login()
    return 'Opening sign-in…'
  }
  if (name === 'logout') {
    if (!user) return 'Not signed in.'
    await ctx.logout()
    return 'Signed out.'
  }
  const { space, page } = await targetPage(state, c, args[0])
  const favorite = name === 'star'
  await workspace.setFavorite({ id: page.id, spaceId: space.id }, favorite)
  page.isFavorite = favorite
  await state.disk.invalidate('/favorites')
  return `${favorite ? 'Starred' : 'Unstarred'} ${page.title}.`
}

function register(state, name, run) {
  return defineCommand(name, async (args, c) => {
    try {
      return await run(args, c, state.ctx)
    } catch (error) {
      state.ctx.signal?.throwIfAborted()
      return fail(`${name === 'folio-logout' ? 'logout' : name}: ${error.message}`)
    }
  })
}

// The bundled rm silences every filesystem exception with -f. Only ENOENT
// is harmless. Keep failures on stderr and process the remaining operands.
async function remove(args, { fs, cwd, signal }) {
  const paths = []
  const flags = new Set()
  const long = new Map([['--recursive', 'r'], ['--force', 'f'], ['--verbose', 'v']])
  let options = true
  for (const arg of args) {
    if (!options || !arg.startsWith('-') || arg === '-') paths.push(arg)
    else if (arg === '--') options = false
    else if (arg === '--help') return output(
      'Usage: rm [-rfv] [--] FILE...\n' +
      '  -r, -R, --recursive   Remove directories and their contents\n' +
      '  -f, --force           Ignore missing files and operands\n' +
      '  -v, --verbose         Print each removal\n' +
      'Files you create in ~ and /tmp are temporary. Folio folders are read-only.\n')
    else if (long.has(arg)) flags.add(long.get(arg))
    else if (/^-[rRfv]+$/.test(arg)) for (const flag of arg.slice(1)) flags.add(flag.toLowerCase())
    else return fail(`rm: unrecognized option '${arg}'`)
  }
  if (!paths.length && !flags.has('f')) return fail('rm: missing operand')
  const recursive = flags.has('r')
  let stdout = '', stderr = ''
  for (const name of paths) {
    signal?.throwIfAborted()
    try {
      // An empty string must never resolve to the current directory.
      if (!name) {
        if (!flags.has('f')) stderr += "rm: cannot remove '': No such file or directory\n"
        continue
      }
      if (/(^|\/)\.{1,2}\/*$/.test(name)) {
        stderr += `rm: refusing to remove '.' or '..' directory: skipping '${name}'\n`
        continue
      }
      const path = fs.resolvePath(cwd, name)
      // lstat checks the directory entry itself, including dangling links.
      const entry = await fs.lstat(path)
      if (!entry.isDirectory && name.endsWith('/')) {
        stderr += `rm: cannot remove '${name}': Not a directory\n`
        continue
      }
      if (entry.isDirectory && !recursive) {
        stderr += `rm: cannot remove '${name}': Is a directory\n`
        continue
      }
      await fs.rm(path, { recursive })
      if (flags.has('v')) stdout += `removed${entry.isDirectory ? ' directory' : ''} '${name}'\n`
    } catch (error) {
      // InMemoryFs puts errno at the start of the message, without .code.
      const code = error.code ?? /^([A-Z]+):/.exec(error.message)?.[1]
      if (flags.has('f') && code === 'ENOENT') continue
      const reason = code === 'ENOENT' ? 'No such file or directory' :
        code === 'EROFS' ? 'Read-only file system' : error.message
      stderr += `rm: cannot remove '${name}': ${reason}\n`
    }
  }
  return output(stdout, stderr, stderr ? 1 : 0)
}

function shellCommands(state) {
  const cmd = (name, run) => register(state, name, run)
  const deleteFile = async (args, c) => {
    if (args.length !== 1) return fail('usage: del FILE', 2)
    const path = c.fs.resolvePath(c.cwd, args[0])
    if (!(await c.fs.lstat(path)).isFile) return fail(`del: ${args[0]}: expected a regular file`)
    await c.fs.rm(path)
    return output()
  }
  return [
    ...accountCommands.map(name => cmd(name === 'logout' ? 'folio-logout' : name, async (args, c, ctx) => {
      if (args[0] === '--help') return output(ACCOUNT)
      if (interactive.includes(name)) {
        // Only a command typed at the prompt may sign in or out or change Folio. A script, alias or
        // substitution cannot.
        const { action } = state
        if (action?.name !== name || action.target !== (args[0] ?? '') || args.length > 1) {
          return fail(`${name}: run directly at the prompt. See man ${name}.`, 2)
        }
        state.action = null
      }
      return output(await account(state, name, args, c, ctx) + '\n')
    })),
    ...editors.map(name => cmd(name, async (args, c, ctx) => {
      if (args[0] === '--help') return output(EDITOR)
      if (state.tty !== name || c.substitutionDepth) return fail(`${name}: needs the terminal; run it on its own, not in a pipe or script.`, 2)
      if (args.length !== 1) return fail(`usage: ${name} FILE`, 2)
      const why = vimUnavailable()
      if (why) return fail(`${name}: ${why}`)
      const target = await editTarget(state, c, args[0])
      await ctx.edit({ ...target, readonly: target.readonly || name === 'view' })
      return output()
    })),
    cmd('folio-help', () => output(HELP)),
    cmd('keys', () => output(KEYS)),
    cmd('folio-history', ([n]) => {
      const start = n && /^\d+$/.test(n) ? Math.max(0, state.history.length - Number(n)) : 0
      return output(state.history.slice(start).map((entry, i) => `${String(i + start + 1).padStart(5)}  ${entry}\n`).join(''))
    }),
    cmd('folio-page', async (args, c) => {
      if (args.length !== 1) return fail('usage: open PAGE')
      const file = await pageFile(c, args[0])
      // The app's address goes to the page once the command finishes (see console.js).
      state.opened = (await pageAt(file, state.disk.cache))?.page.id ?? null
      return output(file + '\n')
    }),
    cmd('folio-pick', async (args, c, ctx) => {
      const choices = await pagesUnder(state, c.cwd)
      if (!choices.length) return fail('No pages here. Try cd /spaces first.')
      const choice = await ctx.pick(choices, args.join(' '), c.cwd.startsWith('/spaces/') ? c.cwd : 'all pages')
      return output(choice?.file || '')
    }),
    cmd('recent', async () => {
      const list = await workspace.documents('recent', 20)
      return output(list.length ? lines(list.map(doc => `${doc.title}  ·  ${doc.spaceName}`)) : 'Nothing opened yet.\n')
    }),
    cmd('search', async args => output(lines(await search(args.join(' '), state.disk.cache)))),
    cmd('refresh', () => {
      state.refresh = true
      return output('Reading Folio again.\n')
    }),
    cmd('man', async ([name], c) => {
      if (!name) return fail('usage: man COMMAND')
      if (accountCommands.includes(name)) return output(ACCOUNT)
      if (editors.includes(name)) return output(EDITOR)
      if (name === 'less' || name === 'more') return output(`${name} [FILE]    or    COMMAND | ${name}\n\n` + KEYS)
      if (folioCommands.includes(name) || name === 'help') return output(HELP)
      if (builtins.includes(name)) return c.exec('builtin help ' + quote(name), { cwd: c.cwd })
      if (!getCommandNames().includes(name)) return fail('No manual entry for ' + name)
      return c.exec(quote(name) + ' --help', { cwd: c.cwd })
    }),
    cmd('color', ([name = 'default']) => {
      if (!palettes.includes(name)) return fail('usage: color ' + palettes.join('|'))
      state.palette = name
      return output('palette: ' + name + '\n')
    }),
    cmd('rm', remove),
    cmd('del', deleteFile), cmd('DEL', deleteFile),
    cmd('whoami', () => output(state.user + '\n')),
    cmd('hostname', () => output('folio\n')),
    cmd('id', () => output(`uid=1000(${state.user}) gid=1000(${state.user}) groups=1000(${state.user})\n`)),
    cmd('uname', (args, c, ctx) => {
      const flags = args.join('').replace(/-/g, '') || 's'
      const fields = { s: 'Linux', n: 'folio', r: ctx.version + '-virtual', v: 'just-bash', m: 'x86_64', o: 'GNU/Linux' }
      if (/[^asnrvmo]/.test(flags)) return fail('usage: uname [-asnrvmo]')
      return output(Object.entries(fields).filter(([k]) => flags.includes('a') || flags.includes(k)).map(([, v]) => v).join(' ') + '\n')
    }),
    cmd('neofetch', (args, c, ctx) => output(`${state.user}@folio\nFolio Linux ${ctx.version}\njust-bash / xterm.js\n`)),
    cmd('reboot', () => { state.reboot = true; return output() }),
    cmd('ls', async (args, c) => {
      const result = await c.origCommand(args.filter(arg => !/^--color(=\w+)?$/.test(arg)))
      if (!result.exitCode) {
        const listing = { args, cwd: c.cwd, text: result.stdout }
        if (args.some(s => /^-[^-]*l/.test(s))) result.stdout = await formatListing(state, listing, false)
        if (!c.substitutionDepth) state.listing = { ...listing, text: result.stdout }
      }
      return result
    }),
    ...['less', 'more'].map(name => cmd(name, async (args, c) => {
      if (args[0] === '--help') return output(`${name} [FILE ...]    or    COMMAND | ${name}\n` + KEYS)
      if (args[0] === '--') args = args.slice(1)
      if (!args.length && !c.stdinProvided && !c.stdin) return fail(`usage: ${name} FILE  or  COMMAND | ${name}`, 2)
      const stdin = decode(c.stdin)
      let data = ''
      for (const arg of args.length ? args : ['-']) {
        data += arg === '-' ? stdin : await c.fs.readFile(c.fs.resolvePath(c.cwd, arg))
        if (data.length > 1024 * 1024) throw new ShellError('input exceeds 1 MiB')
      }
      state.pager = { label: args.join(' ') || 'stdin', text: data }
      return output(data)
    })),
  ]
}

export function createState(palette = 'default', ctx) {
  const user = (ctx.session?.user?.username || 'guest').split('@')[0].toLowerCase().replace(/[^a-z0-9_-]+/g, '-') || 'guest'
  const home = '/home/' + user
  const state = {
    user, home, cwd: home, status: 0, history: [], palette, reboot: false,
    env: { HOME: home, HOSTNAME: 'folio', USER: user, LOGNAME: user, SHELL: '/bin/bash',
      TERM: 'xterm-256color', LANG: 'en_US.UTF-8', PAGER: 'less', TMPDIR: '/tmp' },
  }
  state.disk = createFilesystem(state, ctx.version)
  state.shell = new Bash({
    cwd: home, fs: state.disk.fs, env: state.env, customCommands: shellCommands(state),
    executionLimits: {
      maxCommandCount: 4000, maxLoopIterations: 4000, maxOutputSize: 1024 * 1024,
      maxStringLength: 2 * 1024 * 1024, maxBraceExpansionResults: 5000, maxArrayElements: 16000,
      maxWorkUnits: 200000, maxLiveBytes: 32 * 1024 * 1024,
    },
  })
  state.env = state.shell.getEnv()
  return state
}

export function prompt(state) {
  const { home, cwd, user } = state
  const path = cwd === home || cwd.startsWith(home + '/') ? '~' + cwd.slice(home.length) : cwd
  return `${user}@folio:${safe(path)}$ `
}

// Identify only the command writing to the TTY. A pager piped onward or
// redirected behaves as a plain byte stream and never takes over the screen.
function terminalCommand(shell, source) {
  try {
    const { ast } = shell.transform(source)
    const last = ast.statements.at(-1)?.pipelines.at(-1)?.commands.at(-1)
    if (last?.type !== 'SimpleCommand' || last.redirections.some(redir => redir.operator.includes('>'))) return
    return last.name?.parts[0]?.value
  } catch {
    // Let the interpreter itself report syntax errors.
  }
}

export async function executeCommand(source, state, ctx) {
  state.ctx = ctx
  await state.disk.sync()
  state.listing = state.pager = state.opened = null
  source = source.replace(/^\s*log\s+(in|out)\s*$/, 'log$1')
  const direct = /^(\w+)(?:\s+(['"]?)([A-Za-z0-9_.~:/+-]+)\2)?$/.exec(source.trim())
  state.action = direct && interactive.includes(direct[1]) ? {
    name: direct[1], target: (direct[3] ?? '').replace(/^~\//, state.home + '/'),
  } : null
  const tty = terminalCommand(state.shell, source)
  state.tty = tty
  const prefix = functions + `folio-status() { return ${state.status}; }\nfolio-status\n`
  let result
  try {
    result = await state.shell.exec(prefix + source, {
      env: { ...state.env, COLUMNS: String(ctx.cols), LINES: String(ctx.rows) },
      replaceEnv: true, cwd: state.cwd, signal: ctx.signal, rawScript: true,
    })
  } catch (error) {
    ctx.signal?.throwIfAborted()
    if (!(error instanceof ShellError)) throw error
    result = fail('bash: ' + error.message)
  }
  ctx.signal?.throwIfAborted()
  state.status = result.exitCode
  if (result.env?.PWD?.startsWith('/') && (await state.disk.fs.stat(result.env.PWD).catch(() => null))?.isDirectory) {
    state.cwd = result.env.PWD
    state.env = result.env
  }
  if (/^\s*exit(\s+\d+)?\s*$/.test(source)) state.reboot = true
  const { stdout } = result
  // Interpreter helpers occupy the first lines of each temporary script.
  const offset = prefix.split('\n').length - 1
  const stderr = result.stderr.replace(/^bash: line (\d+):/gm, (message, n) =>
    Number(n) > offset ? `bash: line ${Number(n) - offset}:` : message)
  let kind = 'text', text = stdout, lead = ''
  if (tty === 'clear' && stdout === '\x1b[2J\x1b[H') kind = 'clear'
  if (tty === 'neofetch' && !stderr) kind = 'banner'
  // open and browse end in less, so they page too.
  if (['less', 'more', 'open', 'browse'].includes(tty) && state.pager && stdout.endsWith(state.pager.text) &&
      (state.pager.text || !stderr)) {
    kind = tty === 'more' ? 'more' : 'less'
    text = state.pager.text
    lead = stdout.slice(0, stdout.length - text.length)
  }
  if (['ls', 'll', 'la'].includes(tty) && state.listing?.text === stdout && !stderr) {
    text = await formatListing(state, state.listing, true)
  }
  return { kind, text, lead, stderr, label: state.pager?.label, status: state.status }
}

// Color and columnize terminal listings only. Pipes still see one name per
// line without escape bytes, just as grep, sort and wc expect.
function modeString(stat) {
  const type = stat.isSymbolicLink ? 'l' : stat.isDirectory ? 'd' : '-'
  const bits = [...'rwxrwxrwx'].map((ch, i) => stat.mode & (0o400 >> i) ? ch : '-')
  return type + bits.join('')
}

async function formatListing(state, { args, text, cwd }, tty) {
  const options = args.filter(s => s.startsWith('-'))
  const flags = options.filter(s => !s.startsWith('--')).join('')
  const paths = args.filter(s => !s.startsWith('-'))
  if (!text || /[FRd]/.test(flags) || paths.length > 1 || options.some(s => s.startsWith('--') && !s.startsWith('--color'))) return text
  const color = tty && !options.includes('--color=never')
  const fs = state.disk.fs
  let dir = fs.resolvePath(cwd, paths[0] || '.')
  if (!(await fs.stat(dir).catch(() => null))?.isDirectory) dir = cwd
  const long = flags.includes('l')
  const rows = text.replace(/\n$/, '').split('\n')
  const names = await Promise.all(rows.map(async line => {
    const match = long && /^(\S{10}\s+\d+\s+\S+\s+\S+\s+\S+\s+\S+\s+\d+\s+\S+\s+)(.*)$/.exec(line)
    const name = match ? match[2] : line
    const path = fs.resolvePath(dir, name)
    const stat = await fs.lstat(path).catch(() => null)
    const code = stat?.isSymbolicLink ? 96 : stat?.isDirectory ? 94 : stat?.mode & 0o111 ? 92 : 97
    let prefix = match ? match[1].replace(' user user ', ` ${state.user} ${state.user} `) : ''
    if (match && stat) prefix = modeString(stat) + prefix.slice(10)
    const link = tty && match && stat?.isSymbolicLink ? ' -> ' + safe(await fs.readlink(path)) : ''
    return { name, display: prefix + (color ? ink(code, name) : safe(name)) + link }
  }))
  const width = Math.max(1, ...names.map(item => cells(item.name))) + 2
  const across = long || flags.includes('1') ? 1 : Math.max(1, Math.floor((state.ctx.cols + 1) / width))
  const height = Math.ceil(names.length / across)
  const grid = []
  for (let row = 0; row < height; row++) {
    let line = ''
    for (let i = row; i < names.length; i += height) {
      line += names[i].display
      if (i + height < names.length) line += ' '.repeat(width - cells(names[i].name))
    }
    grid.push(line)
  }
  return grid.join('\n') + '\n'
}

export async function completions(before, state, ctx) {
  state.ctx = ctx
  await state.disk.sync()
  const token = before.match(/(?:\\.|[^\s|;&])+$/)?.[0] ?? ''
  const lead = before.slice(0, before.length - token.length)
  const command = !lead.trim() || /[|;&]\s*$/.test(lead)
  const fs = state.disk.fs
  let choices
  if (command && !token.includes('/')) choices = commands.filter(name => name.startsWith(token))
  else if (/\bcolor\s+$/.test(lead)) choices = palettes.filter(name => name.startsWith(token))
  else {
    const prefix = token.slice(0, token.lastIndexOf('/') + 1)
    const fragment = token.slice(prefix.length)
    const path = prefix.replace(/^~\//, state.home + '/').replace(/\\(.)/g, '$1')
    const dir = fs.resolvePath(state.cwd, path || '.')
    const names = await fs.readdir(dir).catch(() => [])
    const candidates = names.filter(name => name.startsWith(fragment.replace(/\\(.)/g, '$1')) &&
      (!name.startsWith('.') || fragment.startsWith('.')))
    choices = (await Promise.all(candidates.map(async name => {
      const stat = await fs.stat(fs.resolvePath(dir, name)).catch(() => null)
      if (!stat?.isDirectory && (/\bcd\s+$/.test(lead) || command && !(stat?.mode & 0o111))) return null
      return prefix + name.replace(/([^\p{L}\p{N}._/-])/gu, '\\$1') + (stat?.isDirectory ? '/' : '')
    }))).filter(Boolean)
  }
  choices.sort()
  if (!choices.length) return { choices, value: before }
  let common = choices[0]
  while (!choices.at(-1).startsWith(common)) common = common.slice(0, -1)
  const suffix = choices.length === 1 && !common.endsWith('/') ? ' ' : ''
  return { choices, value: lead + common + suffix }
}
