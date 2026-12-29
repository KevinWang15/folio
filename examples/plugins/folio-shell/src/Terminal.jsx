import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { AppFrame, useSession, usePageTitle, usePluginStorage } from '@folio/host'
import { COMMAND_NAMES, run } from './commands.js'
import { Filesystem, pathOf } from './filesystem.js'

const WELCOME = ['Folio Shell — type help to see the commands, Tab to complete names.']
const MAX_HISTORY = 200

export function Terminal({ ctx }) {
  usePageTitle('Terminal')
  const { session } = useSession()
  const [savedHistory, saveHistory] = usePluginStorage(ctx, 'history', [])
  const [lines, setLines] = useState(() => WELCOME.map(text => ({ kind: 'out', text })))
  const [line, setLine] = useState('')
  const [busy, setBusy] = useState(false)
  const [cwd, setCwd] = useState([])
  const [cursor, setCursor] = useState(null)
  const inputRef = useRef(null)
  const endRef = useRef(null)
  const fs = useMemo(() => new Filesystem(), [])
  const prompt = `${session?.user?.username ?? 'guest'}@folio:${pathOf(cwd)}$`

  useLayoutEffect(() => { endRef.current?.scrollIntoView({ block: 'end' }) }, [lines])
  useEffect(() => { inputRef.current?.focus() }, [])

  const print = entries => setLines(current => [...current, ...entries].slice(-2000))

  const submit = async () => {
    const command = line.trim()
    print([{ kind: 'in', text: `${prompt} ${line}` }])
    setLine('')
    setCursor(null)
    if (!command) return
    const history = [...savedHistory.filter(entry => entry !== command), command].slice(-MAX_HISTORY)
    void saveHistory(history)
    const state = { fs, cwd, history, user: session?.user?.username, clear: () => setLines([]) }
    setBusy(true)
    try {
      const output = await run(command, state)
      setCwd(state.cwd)
      print(output.map(text => ({ kind: 'out', text })))
    } catch (error) {
      if (error.message) print([{ kind: 'err', text: error.message }])
    } finally {
      setBusy(false)
      requestAnimationFrame(() => inputRef.current?.focus())
    }
  }

  // Completes the last word: a command name first, then a space or page name in the folder it points into.
  const complete = async () => {
    const words = line.split(' ')
    const last = words.at(-1)
    let options
    if (words.length === 1) {
      options = COMMAND_NAMES.filter(name => name.startsWith(last))
    } else {
      const slash = last.lastIndexOf('/')
      const folder = slash >= 0 ? last.slice(0, slash + 1) || '/' : '.'
      const stem = last.slice(slash + 1)
      const stack = await fs.resolve(cwd, folder).catch(() => null)
      if (!stack) return
      options = (await fs.children(stack.at(-1))).map(child => child.name).filter(name => name.startsWith(stem))
        .map(name => last.slice(0, slash + 1) + name)
    }
    if (options.length === 1) setLine([...words.slice(0, -1), options[0]].join(' '))
    else if (options.length > 1) print([{ kind: 'in', text: `${prompt} ${line}` }, { kind: 'out', text: options.join('  ') }])
  }

  const onKeyDown = event => {
    if (event.key === 'Enter') { event.preventDefault(); if (!busy) void submit() }
    else if (event.key === 'Tab') { event.preventDefault(); void complete() }
    else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      if (!savedHistory.length) return
      const next = event.key === 'ArrowUp'
        ? Math.max(0, (cursor ?? savedHistory.length) - 1)
        : cursor === null ? null : cursor + 1 >= savedHistory.length ? null : cursor + 1
      setCursor(next)
      setLine(next === null ? '' : savedHistory[next])
    } else if (event.key === 'l' && event.ctrlKey) { event.preventDefault(); setLines([]) }
    else if (event.key === 'c' && event.ctrlKey && !window.getSelection()?.toString()) {
      print([{ kind: 'in', text: `${prompt} ${line}^C` }])
      setLine('')
    }
  }

  return (
    <AppFrame topbarLeft={<h1 className="fl-topbar__title">Terminal</h1>}>
      <div className="fsh" onClick={() => { if (!window.getSelection()?.toString()) inputRef.current?.focus() }}>
        <div className="fsh__screen" role="log" aria-live="polite">
          {lines.map((entry, i) => <div key={i} className={`fsh__line fsh__line--${entry.kind}`}>{entry.text || ' '}</div>)}
          <label className="fsh__input">
            <span className="fsh__prompt">{prompt}</span>
            <input ref={inputRef} value={line} spellCheck={false} autoComplete="off" autoCapitalize="none" aria-label="Command"
              disabled={busy} onChange={e => setLine(e.target.value)} onKeyDown={onKeyDown} />
          </label>
          <div ref={endRef} />
        </div>
      </div>
    </AppFrame>
  )
}
