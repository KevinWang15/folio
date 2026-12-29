import { useEffect, useRef, useState } from 'react'
import { navigate, paths, useActiveDocument, useActiveMarkdown, usePluginStorage } from '@folio/host'
import { FloatingMenu } from '@folio/ui'
import { hush, onSay, say } from './bubble.js'
import { Ink } from './Ink.jsx'
import { COLOURS, DEFAULT_PREFS, NAP_KEY, PREFS_KEY } from './prefs.js'
import { TIPS } from './tips.js'

const BREAK_AFTER_MS = 25 * 60 * 1000
const NAP_MS = 30 * 60 * 1000

// Scribbles for two seconds after each change to the open page, and counts writing time for break reminders.
function useWriting(enabled) {
  const markdown = useActiveMarkdown()
  const [writing, setWriting] = useState(false)
  const first = useRef(true)
  const session = useRef({ startedAt: 0, last: 0 })
  useEffect(() => {
    if (first.current || !markdown) { first.current = false; return }
    const now = Date.now()
    if (now - session.current.last > 5 * 60 * 1000) session.current.startedAt = now
    session.current.last = now
    if (enabled && now - session.current.startedAt > BREAK_AFTER_MS) {
      session.current.startedAt = now
      say('You have been writing for 25 minutes. Stand up and stretch?', { ms: 10000 })
    }
    setWriting(true)
    const timer = setTimeout(() => setWriting(false), 2000)
    return () => clearTimeout(timer)
  }, [markdown, enabled])
  return writing
}

function useBubble() {
  const [message, setMessage] = useState(null)
  useEffect(() => onSay(setMessage), [])
  useEffect(() => {
    if (!message?.ms) return
    const timer = setTimeout(hush, message.ms)
    return () => clearTimeout(timer)
  }, [message])
  return message
}

async function askModel(ctx, document, prompt, setThinking) {
  const status = await ctx.ai.status()
  if (status !== 'ready') {
    say(status === 'noKey' ? 'Connect a model under Settings → Ask AI, then ask me again.' : 'I can’t use AI with your account.', { ms: 8000 })
    return
  }
  setThinking(true)
  say('Reading…', { ms: 0 })
  try {
    const run = await ctx.ai.run({
      instructions: 'You are Inkling, a small, friendly writing companion. Answer in at most three short sentences. No preamble.',
      prompt,
      context: { title: document.title, markdown: document.getMarkdown().slice(0, 12000) },
      maxOutputTokens: 300,
    })
    let text = ''
    for await (const event of run.events) {
      if (event.type === 'text-delta') { text += event.text; say(text, { ms: 0 }) }
    }
    await run.result
    say(text || 'I came back with nothing, sorry.', { ms: 20000 })
  } catch (error) {
    say(`That didn’t work: ${error.message}`, { tone: 'error', ms: 8000 })
  } finally {
    setThinking(false)
  }
}

export function Companion({ ctx }) {
  const [stored] = usePluginStorage(ctx, PREFS_KEY, DEFAULT_PREFS)
  const prefs = { ...DEFAULT_PREFS, ...stored }
  const [napUntil, setNapUntil] = usePluginStorage(ctx, NAP_KEY, 0)
  const document = useActiveDocument()
  const writing = useWriting(prefs.breaks)
  const message = useBubble()
  const [menu, setMenu] = useState(null)
  const [thinking, setThinking] = useState(false)
  // The time Inkling last checked its nap; a timer moves it on when the nap ends.
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (napUntil <= now) return
    const timer = setTimeout(() => setNow(Date.now()), napUntil - now)
    return () => clearTimeout(timer)
  }, [napUntil, now])

  const napping = napUntil > now
  const mood = napping ? 'nap' : thinking ? 'reading' : writing ? 'writing' : message?.tone === 'success' ? 'happy' : 'idle'

  const entries = [
    ...(document && prefs.ai ? [
      { kind: 'item', id: 'summary', icon: 'sparkles', label: 'Summarise this page', disabled: thinking,
        onSelect: () => askModel(ctx, document, 'Summarise this page for someone who has not read it.', setThinking) },
      { kind: 'item', id: 'title', icon: 'edit', label: 'Suggest a better title', disabled: thinking,
        onSelect: () => askModel(ctx, document, 'Suggest one clearer title for this page and say why in one sentence.', setThinking) },
    ] : []),
    { kind: 'item', id: 'tip', icon: 'info', label: 'Give me a writing tip', onSelect: () => say(TIPS[Math.floor(Math.random() * TIPS.length)], { ms: 12000 }) },
    { kind: 'sep', id: 'sep' },
    napping
      ? { kind: 'item', id: 'wake', icon: 'sun', label: 'Wake up', onSelect: () => setNapUntil(0) }
      : { kind: 'item', id: 'nap', icon: 'moon', label: 'Nap for 30 minutes', onSelect: () => { hush(); void setNapUntil(Date.now() + NAP_MS) } },
    { kind: 'item', id: 'settings', icon: 'settings', label: 'Settings', onSelect: () => navigate(paths.plugins) },
  ]

  return (
    <div className={`ink ink--${prefs.side}${napping ? ' ink--napping' : ''}`} data-mood={mood}>
      {message && !napping && (
        <div className={`ink__bubble ink__bubble--${message.tone}`} role="status" onClick={hush}>{message.text}</div>
      )}
      <button type="button" className="ink__button" aria-label="Inkling" aria-haspopup="menu" aria-expanded={Boolean(menu)}
        onClick={event => setMenu(menu ? null : event.currentTarget)}>
        <Ink colour={COLOURS[prefs.colour] ?? COLOURS.indigo} mood={mood} />
      </button>
      <FloatingMenu anchor={menu && { element: menu, placement: prefs.side === 'left' ? 'bottom-start' : 'bottom-end' }} entries={entries} onClose={() => setMenu(null)} />
    </div>
  )
}
