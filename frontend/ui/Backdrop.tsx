import { useEffect, useRef, useState } from 'react'

/**
 * Moving backdrops for a page's background. Three designs take turns, one per page load: Aurora (soft
 * light drifting under ruled lines), Linked pages (pages joined by links, with a light following them) and
 * Tide (a field of dots that swells in slow waves). They take Folio's colour tokens, so they follow the
 * light and dark themes; they hold still for reduced motion and pause while the tab is hidden.
 *
 * `?backdrop=aurora|pages|tide` shows one design without moving the turn on.
 */
const BACKDROPS = ['aurora', 'pages', 'tide'] as const
type BackdropDesign = typeof BACKDROPS[number]

const TURN_KEY = 'folio.backdrop'

let chosen: { design: BackdropDesign; next: number | null } | undefined

/** This page load's design. Pages share it, so moving between sign-in and sign-up keeps the same one. */
function chooseDesign() {
  if (chosen) return chosen
  const forced = BACKDROPS.indexOf(new URLSearchParams(window.location.search).get('backdrop') as BackdropDesign)
  if (forced >= 0) return (chosen = { design: BACKDROPS[forced]!, next: null })
  let turn = 0
  try { turn = Number(localStorage.getItem(TURN_KEY)) || 0 } catch { /* storage may be off */ }
  const index = ((turn % BACKDROPS.length) + BACKDROPS.length) % BACKDROPS.length
  return (chosen = { design: BACKDROPS[index]!, next: (index + 1) % BACKDROPS.length })
}

interface Palette { bg: string; ink: string; faint: string; accent: string; accent2: string; dark: boolean }

const channels = (color: string) => {
  const [r = 0, g = 0, b = 0] = color.match(/[\d.]+/g)?.map(Number) ?? []
  return [r, g, b] as const
}

/** Folio's tokens are light-dark() pairs; the browser resolves them for the current theme. */
function readPalette(probe: HTMLElement): Palette {
  const read = (token: string) => {
    probe.style.color = `var(${token})`
    return getComputedStyle(probe).color
  }
  const bg = read('--fl-bg')
  const [r, g, b] = channels(bg)
  return {
    bg,
    ink: read('--fl-text-muted'),
    faint: read('--fl-text-faint'),
    accent: read('--fl-accent'),
    accent2: read('--fl-accent-2'),
    dark: (r * 299 + g * 587 + b * 114) / 1000 < 128,
  }
}

const rgba = (color: string, alpha: number) => {
  const [r, g, b] = channels(color)
  return `rgba(${r}, ${g}, ${b}, ${Math.max(0, Math.min(1, alpha)).toFixed(3)})`
}

interface Scene {
  resize(width: number, height: number): void
  /** `dt` is the seconds since the last frame, already capped so a long pause doesn't jump. */
  draw(ctx: CanvasRenderingContext2D, width: number, height: number, time: number, dt: number, palette: Palette): void
}

// Linked pages: small pages drift at three depths. Nearby pages are joined by a link; now and then a light
// leaves a page, runs along a link, lights up the page it reaches and sometimes carries on to the next.
function pagesScene(): Scene {
  interface Page { x: number; y: number; vx: number; vy: number; depth: number; lit: number }
  interface Pulse { from: number; to: number; start: number; hops: number }
  const LINK = 190
  let pages: Page[] = []
  let pulses: Pulse[] = []
  let nextPulse = 0.4
  let size = { width: 0, height: 0 }
  const makePage = (width: number, height: number): Page => {
    const depth = [0.55, 0.78, 1][Math.floor(Math.random() * 3)]!
    const angle = Math.random() * Math.PI * 2
    const speed = (2 + Math.random() * 4) * depth
    return { x: Math.random() * width, y: Math.random() * height, vx: Math.cos(angle) * speed, vy: Math.sin(angle) * speed, depth, lit: -10 }
  }
  return {
    resize(width, height) {
      const count = Math.round(Math.min(90, Math.max(26, (width * height) / 15_000)))
      // Keep the pages where they were, relative to the new size, so a resize doesn't reshuffle them.
      if (size.width && size.height) {
        for (const page of pages) { page.x *= width / size.width; page.y *= height / size.height }
      }
      size = { width, height }
      while (pages.length < count) pages.push(makePage(width, height))
      if (pages.length > count) { pages = pages.slice(0, count); pulses = [] }
    },
    draw(ctx, width, height, time, dt, palette) {
      const margin = 24
      for (const page of pages) {
        page.x += page.vx * dt
        page.y += page.vy * dt
        if (page.x < -margin) page.x += width + margin * 2
        else if (page.x > width + margin) page.x -= width + margin * 2
        if (page.y < -margin) page.y += height + margin * 2
        else if (page.y > height + margin) page.y -= height + margin * 2
      }

      const neighbours: number[][] = pages.map(() => [])
      ctx.lineWidth = 1
      for (let i = 0; i < pages.length; i++) {
        for (let j = i + 1; j < pages.length; j++) {
          const a = pages[i]!, b = pages[j]!
          const d = Math.hypot(a.x - b.x, a.y - b.y)
          if (d > LINK) continue
          neighbours[i]!.push(j)
          neighbours[j]!.push(i)
          const fade = (1 - d / LINK) ** 1.2 * Math.min(a.depth, b.depth)
          ctx.strokeStyle = rgba(palette.faint, (palette.dark ? 0.5 : 0.42) * fade)
          ctx.beginPath()
          ctx.moveTo(a.x, a.y)
          ctx.lineTo(b.x, b.y)
          ctx.stroke()
        }
      }

      // Lights along links. Arriving lights up the page and may hop on, never straight back.
      if (time >= nextPulse) {
        const starts = pages.map((_, i) => i).filter(i => neighbours[i]!.length)
        const from = starts[Math.floor(Math.random() * starts.length)]
        if (from !== undefined) {
          const options = neighbours[from]!
          pulses.push({ from, to: options[Math.floor(Math.random() * options.length)]!, start: time, hops: 0 })
        }
        nextPulse = time + 0.45 + Math.random() * 0.7
      }
      const travel = 1.3
      const arrived: Pulse[] = []
      const running: Pulse[] = []
      for (const pulse of pulses) {
        const t = (time - pulse.start) / travel
        if (t >= 1) { arrived.push(pulse); continue }
        const a = pages[pulse.from]!, b = pages[pulse.to]!
        if (Math.hypot(a.x - b.x, a.y - b.y) > LINK * 1.15) continue // the pages drifted apart
        running.push(pulse)
        const eased = t * t * (3 - 2 * t)
        const x = a.x + (b.x - a.x) * eased, y = a.y + (b.y - a.y) * eased
        // The link it runs along brightens behind it.
        ctx.strokeStyle = rgba(palette.accent, (palette.dark ? 0.42 : 0.34) * Math.sin(Math.PI * t))
        ctx.lineWidth = 1.25
        ctx.beginPath()
        ctx.moveTo(a.x, a.y)
        ctx.lineTo(x, y)
        ctx.stroke()
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 12)
        glow.addColorStop(0, rgba(palette.accent, palette.dark ? 0.9 : 0.75))
        glow.addColorStop(0.35, rgba(palette.accent, palette.dark ? 0.32 : 0.24))
        glow.addColorStop(1, rgba(palette.accent, 0))
        ctx.fillStyle = glow
        ctx.beginPath()
        ctx.arc(x, y, 12, 0, Math.PI * 2)
        ctx.fill()
      }
      pulses = running
      for (const pulse of arrived) {
        if (pulse.hops > 6) continue
        pages[pulse.to]!.lit = time
        const options = neighbours[pulse.to]!.filter(i => i !== pulse.from)
        if (options.length && Math.random() < 0.8) {
          pulses.push({ from: pulse.to, to: options[Math.floor(Math.random() * options.length)]!, start: time, hops: pulse.hops + 1 })
        }
      }

      // A page: a sheet with a folded corner and a few lines of text, dimmer and smaller further back.
      for (const page of pages) {
        const w = 8 + page.depth * 7, h = w * 1.3, fold = w * 0.3
        const left = page.x - w / 2, top = page.y - h / 2
        const lit = Math.max(0, 1 - (time - page.lit) / 2.2)
        ctx.fillStyle = rgba(palette.bg, 1)
        ctx.strokeStyle = lit > 0
          ? rgba(palette.accent, 0.35 + 0.55 * lit)
          : rgba(palette.ink, (palette.dark ? 0.5 : 0.42) * page.depth)
        ctx.lineWidth = 1
        ctx.beginPath()
        ctx.moveTo(left, top)
        ctx.lineTo(left + w - fold, top)
        ctx.lineTo(left + w, top + fold)
        ctx.lineTo(left + w, top + h)
        ctx.lineTo(left, top + h)
        ctx.closePath()
        ctx.fill()
        if (lit > 0) {
          ctx.fillStyle = rgba(palette.accent, (palette.dark ? 0.24 : 0.14) * lit)
          ctx.fill()
        }
        ctx.stroke()
        ctx.fillStyle = lit > 0 ? rgba(palette.accent, 0.3 + 0.5 * lit) : rgba(palette.faint, (palette.dark ? 0.5 : 0.42) * page.depth)
        const line = Math.max(1, w * 0.09)
        for (let k = 0; k < 3; k++) {
          const lineWidth = (w - 5) * [0.7, 1, 0.55][k]!
          ctx.fillRect(left + 2.5, top + h * (0.34 + k * 0.2), lineWidth, line)
        }
      }
    },
  }
}

// Tide: a field of dots under slow swells. Each swell is a long ribbon that bends as it travels; on a
// crest the dots grow, lift a little and take the accent colour, blue on the left and light blue on the right.
function tideScene(): Scene {
  const GAP = 20
  const LEVELS = 12
  const BANDS = 2
  let columns = 0, rows = 0
  let bend = new Float64Array(0)
  return {
    resize(width, height) {
      columns = Math.ceil(width / GAP) + 1
      rows = Math.ceil(height / GAP) + 2
      bend = new Float64Array(columns)
    },
    draw(ctx, width, height, time, _dt, palette) {
      const offsetX = (width - (columns - 1) * GAP) / 2
      const offsetY = (height - (rows - 1) * GAP) / 2
      for (let col = 0; col < columns; col++) bend[col] = Math.sin((offsetX + col * GAP) * 0.0024 - time * 0.13) * 1.5
      // One path per size and colour band, so a frame is a couple of dozen fills however many dots.
      const paths: Path2D[] = Array.from({ length: LEVELS * BANDS }, () => new Path2D())
      const half = columns / 2
      for (let row = 0; row < rows; row++) {
        const y = offsetY + row * GAP
        for (let col = 0; col < columns; col++) {
          const x = offsetX + col * GAP
          const swell = Math.sin(x * 0.0058 + y * 0.0088 + bend[col]! - time * 0.42)
          const chop = Math.sin(x * 0.0115 - y * 0.0041 + time * 0.29) * 0.45
          const wave = (swell + chop) / 1.45
          const height01 = (wave + 1) / 2
          const level = Math.min(LEVELS - 1, Math.floor(height01 ** 2 * LEVELS))
          const radius = 0.45 + level * 0.2
          const lifted = y - wave * 4
          const path = paths[level * BANDS + (col < half ? 0 : 1)]!
          path.moveTo(x + radius, lifted)
          path.arc(x, lifted, radius, 0, Math.PI * 2)
        }
      }
      paths.forEach((path, i) => {
        const crest = Math.floor(i / BANDS) / (LEVELS - 1)
        const accent = i % BANDS ? palette.accent2 : palette.accent
        ctx.fillStyle = crest > 0.45
          ? rgba(accent, (palette.dark ? 0.8 : 0.66) * (0.35 + 0.65 * crest))
          : rgba(palette.faint, (palette.dark ? 0.26 : 0.22) * (0.5 + crest))
        ctx.fill(path)
      })
    },
  }
}

const SCENES = { pages: pagesScene, tide: tideScene }

function CanvasScene({ scene }: { scene: keyof typeof SCENES }) {
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const probeRef = useRef<HTMLSpanElement>(null)
  useEffect(() => {
    const canvas = canvasRef.current!
    const ctx = canvas.getContext('2d')
    if (!ctx) return
    const current = SCENES[scene]()
    let palette = readPalette(probeRef.current!)
    let width = 0, height = 0
    const still = window.matchMedia('(prefers-reduced-motion: reduce)').matches
    let frame = 0, last = 0, time = 0
    const paint = (dt: number) => {
      ctx.clearRect(0, 0, width, height)
      current.draw(ctx, width, height, time, dt, palette)
    }
    const render = (now: number) => {
      frame = requestAnimationFrame(render)
      if (last && now - last < 1000 / 30 - 2) return // 30 frames a second is plenty for slow drift
      const dt = last ? Math.min(0.1, (now - last) / 1000) : 1 / 30
      last = now
      time += dt
      paint(dt)
    }
    const resize = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1)
      width = canvas.clientWidth
      height = canvas.clientHeight
      canvas.width = Math.round(width * dpr)
      canvas.height = Math.round(height * dpr)
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0)
      current.resize(width, height)
      paint(0)
    }
    const start = () => { last = 0; cancelAnimationFrame(frame); if (!still && !document.hidden) frame = requestAnimationFrame(render) }
    if (still) time = 14 // a settled moment rather than the first frame
    resize()
    start()

    const sizes = new ResizeObserver(resize)
    sizes.observe(canvas)
    // Folio switches themes with data-fl-theme on <html>; the "system" theme follows the OS.
    const retheme = () => { palette = readPalette(probeRef.current!); paint(0) }
    const themes = new MutationObserver(retheme)
    themes.observe(document.documentElement, { attributes: true, attributeFilter: ['data-fl-theme'] })
    const scheme = window.matchMedia('(prefers-color-scheme: dark)')
    scheme.addEventListener('change', retheme)
    document.addEventListener('visibilitychange', start)
    return () => {
      cancelAnimationFrame(frame)
      sizes.disconnect()
      themes.disconnect()
      scheme.removeEventListener('change', retheme)
      document.removeEventListener('visibilitychange', start)
    }
  }, [scene])
  return <>
    <canvas ref={canvasRef} className="fl-backdrop__canvas" />
    <span ref={probeRef} className="fl-backdrop__probe" />
  </>
}

/** A moving background that fills its positioned parent, behind the parent's other content. */
export function Backdrop() {
  const [{ design, next }] = useState(chooseDesign)
  // Hand the next page load the next design. Writing the same value twice (Strict Mode) changes nothing.
  useEffect(() => {
    if (next === null) return
    try { localStorage.setItem(TURN_KEY, String(next)) } catch { /* storage may be off */ }
  }, [next])
  return <div className={`fl-backdrop fl-backdrop--${design}`} aria-hidden="true" data-backdrop={design}>
    {design === 'aurora' ? <>
      <span className="fl-backdrop__light fl-backdrop__light--a" />
      <span className="fl-backdrop__light fl-backdrop__light--b" />
      <span className="fl-backdrop__light fl-backdrop__light--c" />
      <span className="fl-backdrop__rules" />
    </> : <CanvasScene scene={design} />}
  </div>
}
