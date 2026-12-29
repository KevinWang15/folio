import { useEffect, useRef, useState } from 'react'

/**
 * Moving backdrops for a page's background. Three designs take turns, one per page load: Aurora (soft
 * lights under a swaying curtain of light), Text cloud (characters from many scripts billowing like a cloud,
 * changing into one another and catching the light) and Tide (a field of dots under slow swells). They take
 * Folio's colour tokens, so they follow the light and dark themes. With reduced motion they keep moving,
 * slowly; they pause while the tab is hidden.
 *
 * `?backdrop=aurora|text-cloud|tide` shows one design without moving the turn on.
 */
const BACKDROPS = ['aurora', 'text-cloud', 'tide'] as const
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

interface Palette { bg: string; ink: string; faint: string; accent: string; accent2: string; dark: boolean; sans: string; mono: string }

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
    sans: getComputedStyle(probe).getPropertyValue('--fl-font').trim() || 'sans-serif',
    mono: getComputedStyle(probe).getPropertyValue('--fl-mono').trim() || 'monospace',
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

// Text cloud: characters from many scripts, large and small, carried by a slow swirling current. They
// gather into drifting cloud banks, turn into other characters now and then, and a few at a time shine.
const GLYPHS = [
  ...'AaBbEeGgKkMmQRrSsWwxyz&?!',
  ...'#*>`~@/|{}[]()§¶',
  ...'0123456789',
  ...'λΣπΩβδφ∞',
  ...'ЖДЯфж',
  ...'文字書知识页写读想光云言語読思',
  ...'あかさなまやらんアカナノミ',
  ...'한글말',
]
const SERIF = '"Iowan Old Style", "Palatino Linotype", Palatino, Georgia, "Noto Serif SC", "Songti SC", serif'

function textCloudScene(): Scene {
  interface Glyph {
    x: number; y: number; depth: number; family: number; tint: number; outline: boolean
    char: string; next: string; morphAt: number; phase: number; shineAt: number
  }
  const LAYERS = 4
  const glyphs: Glyph[] = []
  let size = { width: 0, height: 0 }
  let nextShine = 0.5
  const pick = () => GLYPHS[Math.floor(Math.random() * GLYPHS.length)]!
  const makeGlyph = (width: number, height: number, time: number): Glyph => {
    const depth = Math.random() ** 1.8 // mostly small and far, a few large and near
    const roll = Math.random()
    return {
      x: Math.random() * width, y: Math.random() * height, depth,
      family: roll < 0.55 ? 0 : roll < 0.8 ? 1 : 2,
      tint: Math.random() < 0.2 ? 1 : Math.random() < 0.08 ? 2 : 0,
      outline: depth > 0.62 && Math.random() < 0.6,
      char: pick(), next: pick(), morphAt: time + 2 + Math.random() * 12, phase: Math.random() * Math.PI * 2, shineAt: -10,
    }
  }
  // A divergence-free current (the curl of a few moving waves) swirls the glyphs without bunching them up,
  // while a slow breeze carries everything to the right.
  const current = (x: number, y: number, t: number) => {
    const a = 0.0021 * x + t * 0.05, b = 0.0027 * y - t * 0.04, c = 0.0016 * (x + y) - t * 0.03
    return {
      vx: 7 - 18 * Math.sin(a) * Math.sin(b) + 10 * Math.cos(c),
      vy: -14 * Math.cos(a) * Math.cos(b) - 10 * Math.cos(c),
    }
  }
  // Where the cloud banks are: glyphs inside them show, those in the gaps fade nearly away.
  const cloud = (x: number, y: number, t: number) => {
    const n = Math.sin(x * 0.0042 + t * 0.045) * Math.cos(y * 0.0051 - t * 0.035)
      + 0.65 * Math.sin((x + y) * 0.0031 - t * 0.05 + 1.3)
      + 0.35 * Math.sin(x * 0.0093 - y * 0.0071 + t * 0.07)
    const k = Math.min(1, Math.max(0, (n + 0.05) / 1.05))
    return k * k * (3 - 2 * k)
  }
  return {
    resize(width, height) {
      if (size.width && size.height) {
        for (const glyph of glyphs) { glyph.x *= width / size.width; glyph.y *= height / size.height }
      }
      size = { width, height }
      const count = Math.round(Math.min(320, Math.max(90, (width * height) / 4800)))
      while (glyphs.length < count) glyphs.push(makeGlyph(width, height, 0))
      glyphs.length = count
      // Far layers first; within a layer, one font change per family.
      glyphs.sort((p, q) => Math.floor(p.depth * LAYERS) - Math.floor(q.depth * LAYERS) || p.family - q.family)
    },
    draw(ctx, width, height, time, dt, palette) {
      const base = ctx.getTransform()
      const families = [palette.sans, SERIF, palette.mono]
      const tints = [palette.faint, palette.accent, palette.accent2]
      const margin = 70
      if (time >= nextShine) {
        const visible = glyphs.filter(g => g.depth > 0.18 && g.depth < 0.8 && cloud(g.x, g.y, time) > 0.6)
        const glyph = visible[Math.floor(Math.random() * visible.length)]
        if (glyph) glyph.shineAt = time
        nextShine = time + 0.35 + Math.random() * 0.6
      }
      ctx.textAlign = 'center'
      ctx.textBaseline = 'middle'
      let font = ''
      for (const g of glyphs) {
        const flow = current(g.x, g.y, time)
        const pace = 0.45 + g.depth * 0.9 // nearer glyphs move faster, which gives the cloud depth
        g.x += flow.vx * pace * dt
        g.y += flow.vy * pace * dt
        if (g.x < -margin) g.x += width + margin * 2
        else if (g.x > width + margin) g.x -= width + margin * 2
        if (g.y < -margin) g.y += height + margin * 2
        else if (g.y > height + margin) g.y -= height + margin * 2

        const presence = 0.05 + 0.95 * cloud(g.x, g.y, time)
        const shine = Math.max(0, Math.sin(Math.PI * Math.min(1, (time - g.shineAt) / 2.2)))
        // Large glyphs stay faint so they read as depth, not as words.
        const strength = (palette.dark ? 0.5 : 0.42) * (1 - g.depth * 0.72) * presence
        const glyphSize = 11 + g.depth * g.depth * 92
        const nextFont = `${g.family === 2 ? 500 : 400} 48px ${families[g.family]}`
        if (nextFont !== font) { ctx.font = nextFont; font = nextFont }

        // Changing character: the old one shrinks away as the new one grows in.
        let morph = 0
        if (time >= g.morphAt) {
          morph = Math.min(1, (time - g.morphAt) / 1.4)
          if (morph >= 1) { g.char = g.next; g.next = pick(); g.morphAt = time + 6 + Math.random() * 12; morph = 0 }
        }
        const sway = Math.sin(time * 0.32 + g.phase) * 0.14
        const breathe = 1 + Math.sin(time * 0.5 + g.phase * 1.7) * 0.06
        const layers: Array<[string, number, number]> = morph > 0
          ? [[g.char, 1 - morph, 1 - 0.35 * morph], [g.next, morph, 0.7 + 0.3 * morph]]
          : [[g.char, 1, 1]]
        for (const [char, alpha, grow] of layers) {
          const scale = (glyphSize / 48) * breathe * grow
          const cos = Math.cos(sway) * scale, sin = Math.sin(sway) * scale
          ctx.setTransform(base.a * cos, base.a * sin, -base.a * sin, base.a * cos, base.e + base.a * g.x, base.f + base.a * g.y)
          const tint = shine > 0 ? (g.tint === 2 ? palette.accent2 : palette.accent) : tints[g.tint]!
          const a = Math.min(1, strength * alpha + shine * alpha * (palette.dark ? 0.85 : 0.7))
          if (shine > 0.05) {
            ctx.shadowColor = rgba(tint, 0.9 * shine)
            ctx.shadowBlur = 16 * shine * base.a
          }
          if (g.outline && shine === 0) {
            ctx.strokeStyle = rgba(tint, a * 0.9)
            ctx.lineWidth = 1.1 / scale
            ctx.strokeText(char, 0, 0)
          } else {
            ctx.fillStyle = rgba(tint, a)
            ctx.fillText(char, 0, 0)
          }
          if (shine > 0.05) { ctx.shadowBlur = 0; ctx.shadowColor = 'transparent' }
        }
      }
      ctx.setTransform(base)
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

const SCENES = { 'text-cloud': textCloudScene, tide: tideScene }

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
    // Reduced motion slows the scene down rather than stopping it.
    const pace = window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 0.35 : 1
    let frame = 0, last = 0, time = 4 // start a few seconds in, when the scene has settled
    const paint = (dt: number) => {
      ctx.clearRect(0, 0, width, height)
      current.draw(ctx, width, height, time, dt, palette)
    }
    const render = (now: number) => {
      frame = requestAnimationFrame(render)
      if (last && now - last < 1000 / 30 - 2) return // 30 frames a second is plenty for slow drift
      const dt = (last ? Math.min(0.1, (now - last) / 1000) : 1 / 30) * pace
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
    const start = () => { last = 0; cancelAnimationFrame(frame); if (!document.hidden) frame = requestAnimationFrame(render) }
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
      <span className="fl-backdrop__veil" />
    </> : <CanvasScene scene={design} />}
  </div>
}
