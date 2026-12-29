import { useEffect, useRef, useState } from 'react'
import { useActiveDocument, usePluginStorage, useSession } from '@folio/host'
import { remark, tooSimilar } from './ai.js'
import { Owl } from './Owl.jsx'
import { Panel } from './Panel.jsx'
import { POSITION_KEY, PREFS_KEY, withDefaults } from './prefs.js'
import { useStrings } from './strings.js'

const SLEEP_AFTER_MS = 2 * 60_000
const FIRST_REMARK_MS = 45_000
const REMARK_EVERY_MS = 4 * 60_000
const BUBBLE_MS = 9000
const MOOD_MS = 2400
// The pose for each mood a remark comes with; the others leave Quill idle.
const POSES = { amused: 'happy', impressed: 'happy', puzzled: 'puzzled' }

// Quill in the corner: perched on the bottom edge, where you drag it, sleeping when you're away, remarking on
// the page now and then, and opening its panel when you click it.
export function Companion({ ctx }) {
  const { t, language } = useStrings()
  const [stored] = usePluginStorage(ctx, PREFS_KEY, null)
  const prefs = withDefaults(stored)
  const [x, setX, positionLoaded] = usePluginStorage(ctx, POSITION_KEY, 0.92)
  const { session } = useSession()
  const doc = useActiveDocument()
  const [status, setStatus] = useState(null)
  const [open, setOpen] = useState(false)
  const [bubble, setBubble] = useState(null)
  const [pose, setPose] = useState('idle')
  const [asleep, setAsleep] = useState(false)
  const recent = useRef([])
  const drag = useRef(null)
  const root = useRef(null)

  // Whether the AI connection is ready; checked again when the account changes.
  const userId = session?.user?.id
  useEffect(() => {
    let alive = true
    ctx.ai.status().then(value => { if (alive) setStatus(value) }, () => { if (alive) setStatus('noKey') })
    return () => { alive = false }
  }, [ctx, userId, open])

  const say = (text, ms = BUBBLE_MS) => setBubble({ text, until: Date.now() + ms })
  useEffect(() => {
    if (!bubble) return
    const timer = setTimeout(() => setBubble(null), bubble.until - Date.now())
    return () => clearTimeout(timer)
  }, [bubble])

  // A mood shows for a moment, then Quill settles back; thinking lasts until the next mood.
  const mood = next => {
    setAsleep(false)
    setPose(next)
  }
  useEffect(() => {
    if (pose === 'idle' || pose === 'think') return
    const timer = setTimeout(() => setPose('idle'), MOOD_MS)
    return () => clearTimeout(timer)
  }, [pose])

  // Asleep after a while without you; any key, click or scroll wakes Quill.
  useEffect(() => {
    let timer = setTimeout(() => setAsleep(true), SLEEP_AFTER_MS)
    const awake = () => {
      clearTimeout(timer)
      setAsleep(false)
      timer = setTimeout(() => setAsleep(true), SLEEP_AFTER_MS)
    }
    const events = ['pointerdown', 'keydown', 'wheel']
    for (const name of events) window.addEventListener(name, awake, { passive: true })
    return () => {
      clearTimeout(timer)
      for (const name of events) window.removeEventListener(name, awake)
    }
  }, [])

  // Hello, once per page load.
  useEffect(() => {
    const timer = setTimeout(() => say(t.hello(prefs.name), 6000), 1200)
    return () => clearTimeout(timer)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps -- once, in the language of the first render

  // Remarks on the page you're reading: the first after a while on it, then at most every few minutes, only
  // while the tab is in front, you're awake, and nothing else is going on.
  const documentId = doc?.documentId
  const quiet = open || asleep
  useEffect(() => {
    if (!prefs.chatty || !prefs.readPage || status !== 'ready' || !documentId || quiet) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      if (document.hidden || !doc) return
      setPose('think')
      const line = await remark(ctx, { name: prefs.name, language, doc, recent: recent.current, signal: controller.signal }).catch(() => null)
      if (controller.signal.aborted) return
      if (line && !tooSimilar(line.line, recent.current)) {
        recent.current = [...recent.current, line.line].slice(-8)
        say(line.line)
        setPose(POSES[line.mood] ?? 'idle')
      } else setPose('idle')
    }, recent.current.length ? REMARK_EVERY_MS : FIRST_REMARK_MS)
    return () => { clearTimeout(timer); controller.abort() }
  }, [ctx, documentId, prefs.chatty, prefs.readPage, prefs.name, status, quiet, language]) // eslint-disable-line react-hooks/exhaustive-deps -- doc is read when the timer fires

  // Drag Quill along the bottom edge; a click without moving opens the panel.
  const down = event => {
    if (event.button !== 0) return
    drag.current = { startX: event.clientX, moved: false, id: event.pointerId }
    event.currentTarget.setPointerCapture(event.pointerId)
  }
  const move = event => {
    const state = drag.current
    if (!state || state.id !== event.pointerId) return
    if (Math.abs(event.clientX - state.startX) > 4) state.moved = true
    if (state.moved) root.current.style.left = `${Math.min(window.innerWidth - 36, Math.max(36, event.clientX))}px`
  }
  const dragged = useRef(false)
  const up = event => {
    const state = drag.current
    drag.current = null
    if (!state || state.id !== event.pointerId) return
    dragged.current = state.moved
    if (state.moved) void setX(Math.min(0.97, Math.max(0.03, event.clientX / window.innerWidth)))
  }
  // A click (or Enter or Space) wakes a sleeping Quill, or opens and closes the panel; the end of a drag doesn't.
  const click = () => {
    if (dragged.current) { dragged.current = false; return }
    if (asleep) { setAsleep(false); say(t.petted, 2500); setPose('happy'); return }
    setBubble(null)
    setOpen(value => !value)
  }

  if (!positionLoaded || !session?.user) return null
  // Where you left Quill, kept on screen however narrow the window.
  const left = `clamp(36px, ${(x * 100).toFixed(2)}vw, calc(100vw - 36px))`
  const side = x > 0.5 ? 'left' : 'right'
  return (
    <div ref={root} className="quill" style={{ left }} data-side={side} data-open={open || undefined}>
      {open && <Panel ctx={ctx} prefs={prefs} status={status} mood={mood} onClose={() => setOpen(false)} />}
      {bubble && !open && <p className="quill-bubble" role="status" onClick={() => setBubble(null)}>{bubble.text}</p>}
      <button type="button" className="quill-perch" aria-label={prefs.name} aria-expanded={open}
        onPointerDown={down} onPointerMove={move} onPointerUp={up} onPointerCancel={() => { drag.current = null }} onClick={click}
        onKeyDown={event => { if (event.key === 'Escape') setOpen(false) }}>
        <Owl plumage={prefs.plumage} pose={asleep && !open ? 'sleep' : pose} />
      </button>
    </div>
  )
}
