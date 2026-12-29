import {
  banner, cells, CLEAR, CRLF, CSI, displayText, ERASE, ESC, fit, HIDE, hint, ink, paintPrompt, safe, SHOW, wrap,
} from './ansi.js'
import { browser } from './browser.js'
import { less } from './less.js'
import { completions, createState, executeCommand, prompt } from './commands.js'
import { fromRoute, toRoute } from './filesystem.js'
import { pageInfo, ShellError, spaces } from './folio.js'

const RESET_SCREEN = CLEAR + CSI + '3J'
const PASTE_BEGIN = CSI + '200~', PASTE_END = CSI + '201~'
const LINE_LIMIT = 4096
const PASTE_TOO_LONG = `Paste skipped. The line limit is ${LINE_LIMIT} characters.`
const loginArgs = line => /^\s*(?:login|log\s+in)\s+\S/.test(line) &&
  !/^\s*(?:login|log\s+in)\s+--(?:status|help)\s*$/.test(line)
const FN = new Map([[ESC + 'OP', 'help'], [ESC + 'OQ', 'ls'], [ESC + 'OR', 'browse'],
  [ESC + 'OS', 'ls /recent'], [CSI + '15~', 'ls /favorites']])

// Edit one physical row, panning long command lines. Submission echoes the
// complete command through the normal autowrapping terminal output stream.
function editingRow(label, buffer, cursor, cols) {
  const raw = [...buffer]
  const usable = Math.max(4, cols - 1)
  if (cells(label) > usable - 8) label = label.replace(/^[^:]+@folio:/, '')
  if (cells(label) > usable - 8) label = '…' + [...fit([...label].reverse().join(''), Math.max(2, usable - 9))].reverse().join('')
  const width = Math.max(1, usable - cells(label))
  let left = raw.slice(0, cursor).join('')
  if (cells(left) >= width) {
    left = [...fit([...left].reverse().join(''), width - 2)].reverse().join('')
    left = '«' + left
  }
  const rest = raw.slice(cursor).join('')
  const available = width - cells(left)
  const right = cells(rest) > available ? fit(rest, available - 1) + '»' : rest
  return ERASE + paintPrompt(label) + ink(97, left + right) + CSI + (cells(label + left) + 1) + 'G' + SHOW
}

export class ConsoleDriver {
  constructor(term, host, palette) {
    this.term = term
    this.host = host
    this.state = createState(palette, host.data())
    this.buffer = ''
    this.cursor = 0
    this.draft = ''
    this.historyIndex = null
    this.notices = []
    this.pending = []
    this.disposables = [
      term.onData(data => this.input(data)),
      term.onResize(() => this.modal ? this.modal.resize?.() : this.redraw()),
    ]
  }

  dispose() {
    this.closed = true
    this.interrupt()
    for (const sub of this.disposables) sub.dispose()
  }

  write(text) {
    if (!this.closed) this.term.write(text)
  }

  context() {
    const { term } = this
    const signal = this.job?.signal
    return {
      ...this.host.data(), signal,
      get cols() { return term.cols },
      get rows() { return term.rows },
      login: () => this.host.login(),
      logout: () => this.host.logout(),
      pick: (items, initial, scope) => this.wait(done => browser(this.term, items, initial, scope, done)),
      // Vim takes the screen until it quits; keys meanwhile go to Vim, not the shell.
      edit: target => this.wait(done => {
        this.host.edit(target).then(() => done(), error => { this.notice(error.message); done() })
        return { key() {}, close: () => this.term.focus() }
      }),
    }
  }

  wait(start) {
    return new Promise(resolve => {
      const finish = result => {
        this.modal?.close?.()
        this.modal = null
        resolve(result)
      }
      this.modal = { ...start(finish), finish }
    })
  }

  async more(lines) {
    let left = this.term.rows - 1
    for (const line of lines) {
      let rest = safe(line)
      do {
        this.job.signal.throwIfAborted()
        if (left <= 0) {
          this.write(ink('30;103', ' -- More --  Space / Enter / Q '))
          const action = await this.wait(done => ({
            key(data, pasted) {
              if (pasted) return
              if (data === ' ' || data === '\r') done(data)
              if (data === ESC || /^[qQ]$/.test(data)) done(null)
            },
            close: () => this.write(ERASE),
          }))
          if (!action) return
          left = action === '\r' ? 1 : this.term.rows - 1
        }
        const chunk = fit(rest, Math.max(2, this.term.cols))
        this.write(chunk + CRLF)
        rest = rest.slice(chunk.length)
        left--
      } while (rest)
    }
  }

  async emit({ kind, text = '', stderr = '', lead, label }) {
    if (this.closed) return
    if (kind === 'clear') return this.write(RESET_SCREEN)
    if (kind === 'banner') return this.write(banner(this.state, { ...this.context(), spaceCount: this.state.spaceCount }) + CRLF)
    if (kind === 'more' || kind === 'less') {
      if (lead || stderr) await this.emit({ text: lead, stderr })
      const lines = text.replace(/\x1b\[[0-9;]*m/g, '').replace(/\r\n/g, '\n').replace(/\n$/, '').split('\n')
      if (kind === 'less') return this.wait(done => less(this.term, lines, label, done))
      await this.more(lines)
      if (lines.at(-1)?.trim()) this.write(CRLF)
      return
    }
    if (text) this.write(displayText(text) + (text.endsWith('\n') ? '' : CRLF))
    if (stderr) this.write(CSI + '91m' + displayText(stderr) + (stderr.endsWith('\n') ? '' : CRLF))
    // Separate visible output from the next prompt. Silent commands and
    // alternate-screen programs don't consume an extra scrollback row.
    if ((stderr || text).replace(/\x1b\[[0-9;]*m/g, '').replace(/\n$/, '').split('\n').at(-1)?.trim()) this.write(CRLF)
  }

  notice(text) {
    this.notices.push(ink(93, '[FOLIO] ') + safe(text) + CRLF)
    this.redraw()
  }

  redraw() {
    if (this.job || this.closed) return
    if (this.notices.length) this.write(ERASE + this.notices.splice(0).join(''))
    if (this.reverse) {
      const { query, index } = this.reverse
      const label = (index < 0 ? 'failed ' : '') + '(reverse-i-search) ' + query + ': '
      return this.write(editingRow(label, this.state.history[index] ?? '', 0, this.term.cols))
    }
    const label = prompt(this.state)
    if (loginArgs(this.buffer)) return this.write(editingRow(label, 'login [sign-in page]', 20, this.term.cols))
    this.write(editingRow(label, this.buffer, this.cursor, this.term.cols))
  }

  edit(line, cursor = [...line].length) {
    this.buffer = line
    this.cursor = cursor
    this.redraw()
  }

  interrupt() {
    this.pending.length = 0
    this.job?.abort()
    this.modal?.finish(null)
  }

  async perform(task, navigate = true) {
    const job = new AbortController()
    this.job = job
    const before = this.state.cwd
    this.write(HIDE)
    try {
      await task(this.context())
      job.signal.throwIfAborted()
      if (this.state.reboot) {
        this.state = createState(this.state.palette, this.host.data())
        await this.startup({ pathname: '/', hash: '', search: '' })
        this.host.navigate('/')
      }
    } catch (error) {
      if (this.job !== job || this.closed) return
      this.state.status = job.signal.aborted ? 130 : 1
      if (job.signal.aborted) this.write('^C' + CRLF)
      else {
        if (!(error instanceof ShellError)) console.error('Folio Linux', error)
        this.write(ink(91, error instanceof ShellError ? error.message : 'Command failed.') + CRLF + CRLF)
      }
    } finally {
      if (this.job === job && !this.closed) {
        this.job = null
        // The address follows: to a page you opened, or else to the folder you moved to.
        if (navigate && this.state.opened) this.host.navigate('/docs/' + this.state.opened)
        else if (navigate && before !== this.state.cwd) void toRoute(this.state).then(route => this.host.navigate(route))
        this.host.palette(this.state.palette)
        this.redraw()
        while (this.pending.length && !this.job) this.input(this.pending.shift())
      }
    }
  }

  async startup(location) {
    const signal = this.job.signal
    this.write(RESET_SCREEN + CSI + '?2004h' + HIDE)
    const ctx = this.context()
    const list = ctx.session?.user ? await spaces(this.state.disk.cache).catch(() => null) : null
    signal.throwIfAborted()
    this.state.spaceCount = list?.length ?? null
    await this.state.disk.sync()
    this.write(banner(this.state, { ...ctx, spaceCount: this.state.spaceCount }) + CRLF)
    if (location.pathname === '/' && !location.search) {
      if (ctx.rows >= 16) {
        this.write(paintPrompt(prompt(this.state)) + ink(97, 'ls') + CRLF)
        await this.emit(await executeCommand('ls', this.state, ctx))
      }
      this.write(hint(ctx.cols, Boolean(ctx.session?.user)) + CRLF)
    } else await this.showLocation(location)
  }

  boot(location) {
    return this.perform(() => this.startup(location), false)
  }

  async showLocation(location) {
    const ctx = this.context()
    this.state.ctx = ctx
    await this.state.disk.sync()
    const { dir, doc, file } = await fromRoute(location, this.state)
    this.state.env.OLDPWD = this.state.cwd
    this.state.env.PWD = this.state.cwd = dir
    if (!doc) return this.emit(await executeCommand('ls', this.state, ctx))
    // A page: its overview, then what you can do with it.
    const name = file?.split('/').at(-1)
    const lines = [...pageInfo(doc, file ?? '(not in your spaces)'), '',
      name ? `less ${name}    cat ${name}    ${doc.isFavorite ? 'unstar' : 'star'} ${name}` : '']
    const body = lines.flatMap(line => wrap(line, ctx.cols))
    await this.emit({ text: body.map((line, i) => i ? line : ink(96, line)).join('\n') + '\n' })
  }

  location(location) {
    if (this.job) this.interrupt()
    this.reverse = null
    this.write(ERASE)
    this.buffer = ''
    this.cursor = 0
    this.historyIndex = null
    return this.perform(() => this.showLocation(location), false)
  }

  submit(line) {
    const label = prompt(this.state)
    if (loginArgs(line)) {
      this.historyIndex = null
      this.state.status = 2
      this.write(ERASE + paintPrompt(label) + 'login' + CRLF +
        ink(93, 'Run login on its own. Folio\'s sign-in page asks for your details.') + CRLF + CRLF)
      return this.edit('')
    }
    this.write(ERASE + paintPrompt(label) + ink(97, line) + CRLF)
    this.historyIndex = null
    this.cursor = 0
    this.buffer = ''
    if (!line.trim()) return this.redraw()
    const history = this.state.history
    if (line !== history.at(-1)) history.push(line)
    if (history.length > 100) history.shift()
    return this.perform(async ctx => {
      const result = await executeCommand(line, this.state, ctx)
      await this.emit(result)
    })
  }

  history(delta) {
    const entries = this.state.history
    if (this.historyIndex === null) {
      if (delta > 0 || !entries.length) return
      this.draft = this.buffer
    }
    const next = Math.max(0, (this.historyIndex ?? entries.length) + delta)
    this.historyIndex = next >= entries.length ? null : next
    this.edit(entries[next] ?? this.draft)
  }

  reverseSearch(data) {
    const entries = this.state.history
    if (!this.reverse) this.reverse = { query: '', index: entries.length }
    const search = this.reverse
    if (data === ESC || data === '\x07' || data === '\x03' || data === '\r') {
      this.reverse = null
      if (data === '\r' && search.index >= 0) return this.submit(entries[search.index])
      return this.redraw()
    }
    if (data === CSI + 'C' || data === CSI + 'F' || data === '\x05') {
      this.reverse = null
      return this.edit(entries[search.index] ?? this.buffer)
    }
    let from = entries.length
    if (data === '\x12') from = search.index < 0 ? entries.length : search.index
    else if (data === '\x7f' || data === '\x08') search.query = [...search.query].slice(0, -1).join('')
    else if (!data.startsWith(ESC)) search.query = (search.query + safe(data)).slice(0, 128)
    search.index = entries.findLastIndex((entry, i) => i < from && entry.includes(search.query))
    this.redraw()
  }

  complete() {
    const chars = [...this.buffer]
    const before = chars.slice(0, this.cursor).join('')
    return this.perform(async ctx => {
      const { choices, value } = await completions(before, this.state, ctx)
      if (choices.length > 1) this.write(ERASE + ink(96, choices.join('  ')) + CRLF)
      this.edit(value + chars.slice(this.cursor).join(''), [...value].length)
    }, false)
  }

  input(data) {
    if (this.closed) return
    if (data === '\x03' && this.job) return this.interrupt()
    const pasted = data.startsWith(PASTE_BEGIN) && data.endsWith(PASTE_END)
    if (pasted && data.length > LINE_LIMIT + PASTE_BEGIN.length + PASTE_END.length) {
      return this.notice(PASTE_TOO_LONG)
    }
    // Keep the brackets while input is queued. Pasted text must never be
    // interpreted as a pager, login or voting shortcut.
    if (this.job && !this.modal) {
      if (this.pending.length < 128 && (pasted || data.length <= LINE_LIMIT)) this.pending.push(data)
      return
    }
    if (pasted) data = safe(data.slice(PASTE_BEGIN.length, -PASTE_END.length))
    if (this.modal) return this.modal.key(data, pasted)
    if (data === '\x12' || this.reverse) return this.reverseSearch(data)
    const chars = [...this.buffer], cursor = this.cursor
    if (FN.has(data)) return this.submit(FN.get(data))
    switch (data) {
      case '\r': case '\n': return this.submit(this.buffer)
      case '\x03':
        this.write(ERASE + paintPrompt(prompt(this.state)) + (loginArgs(this.buffer) ? 'login' : safe(this.buffer)) + '^C' + CRLF)
        this.historyIndex = null
        return this.edit('')
      case '\x0c': this.write(RESET_SCREEN); return this.redraw()
      case '\x0b': return this.edit(chars.slice(0, cursor).join(''))
      case CSI + '21~': return this.edit('search ')
      case '\x04':
        if (!this.buffer) return this.submit('exit')
        chars.splice(cursor, 1)
        return this.edit(chars.join(''), cursor)
      case '\t': return this.complete()
      case ESC: this.historyIndex = null; return this.edit('')
      case '\x10': case CSI + 'A': return this.history(-1)
      case '\x0e': case CSI + 'B': return this.history(1)
      case CSI + '5~': return this.term.scrollPages(-1)
      case CSI + '6~': return this.term.scrollPages(1)
      case CSI + 'H': case '\x01': return this.edit(this.buffer, 0)
      case CSI + 'F': case '\x05': return this.edit(this.buffer)
      case '\x02': case CSI + 'D': return this.edit(this.buffer, Math.max(0, cursor - 1))
      case '\x06': case CSI + 'C': return this.edit(this.buffer, Math.min(chars.length, cursor + 1))
      case '\x15': return this.edit(chars.slice(cursor).join(''), 0)
      case '\x17': {
        const prefix = chars.slice(0, cursor).join('').replace(/\S+\s*$/, '')
        return this.edit(prefix + chars.slice(cursor).join(''), [...prefix].length)
      }
      case '\x08': case '\x7f':
        if (cursor) chars.splice(cursor - 1, 1)
        return this.edit(chars.join(''), Math.max(0, cursor - 1))
      case CSI + '3~':
        chars.splice(cursor, 1)
        return this.edit(chars.join(''), cursor)
      default:
        if (data.startsWith(ESC)) return
        if (this.buffer.length + data.length > LINE_LIMIT) {
          if (pasted) this.notice(PASTE_TOO_LONG)
          return
        }
        data = safe(data)
        chars.splice(cursor, 0, ...data)
        return this.edit(chars.join(''), cursor + [...data].length)
    }
  }
}
