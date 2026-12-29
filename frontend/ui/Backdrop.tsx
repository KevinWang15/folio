import { useEffect, useRef, useState } from 'react'

/**
 * Moving backdrops for a page's background. Three designs take turns, one per page load: Aurora (soft
 * lights and a swaying band of colour), Threads (bundles of fine lines that undulate and twist like silk)
 * and Tide (a field of dots under slow swells). They take Folio's colour tokens, so they follow the light
 * and dark themes. With reduced motion they keep moving, slowly and in place; they pause while the tab is
 * hidden.
 *
 * `?backdrop=aurora|threads|tide` shows one design without moving the turn on.
 */
const BACKDROPS = ['aurora', 'threads', 'tide'] as const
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

// Threads: two bundles of fine lines cross the page, one above and one below the middle, drifting in
// opposite directions. Each bundle undulates, fans out and pinches together, which twists it like a silk
// ribbon; now and then a bead of light runs along one of its lines.
function threadsScene(): Scene {
  const STRANDS = 26
  const STEP = 16
  interface Bead { ribbon: number; strand: number; start: number; speed: number }
  const ribbons = [
    { y: 0.27, amp: 0.085, spread: 0.11, twist: 0.0026, pace: 1, phase: 0.4, tint: 'accent' as const },
    { y: 0.75, amp: 0.075, spread: 0.095, twist: 0.0021, pace: -0.8, phase: 2.6, tint: 'accent2' as const },
  ]
  let beads: Bead[] = []
  let nextBead = 0.8
  // Each strand's colour runs along x only, so its gradient is made once per size and theme.
  let strokes: { palette: Palette; width: number; styles: CanvasGradient[][] } | null = null
  const strokeStyles = (ctx: CanvasRenderingContext2D, width: number, palette: Palette) => {
    if (strokes?.palette === palette && strokes.width === width) return strokes.styles
    const peak = palette.dark ? 0.55 : 0.46
    const styles = ribbons.map(r => {
      const main = r.tint === 'accent' ? palette.accent : palette.accent2
      const other = r.tint === 'accent' ? palette.accent2 : palette.accent
      return Array.from({ length: STRANDS }, (_, i) => {
        // Middle strands are the brightest, so the bundle looks rounded rather than flat.
        const weight = (1 - Math.abs(i / (STRANDS - 1) - 0.5) * 2) ** 0.7 * 0.8 + 0.2
        const gradient = ctx.createLinearGradient(0, 0, width, 0)
        gradient.addColorStop(0, rgba(main, 0))
        gradient.addColorStop(0.18, rgba(main, peak * weight))
        gradient.addColorStop(0.55, rgba(other, peak * weight * 0.85))
        gradient.addColorStop(0.85, rgba(main, peak * weight * 0.7))
        gradient.addColorStop(1, rgba(main, 0))
        return gradient
      })
    })
    strokes = { palette, width, styles }
    return styles
  }
  // The line's height at x: the bundle's centre line plus this strand's share of how far it fans out.
  const strandY = (r: typeof ribbons[number], x: number, s: number, height: number, time: number) => {
    const t = time * 0.16 * r.pace
    const centre = height * r.y
      + Math.sin(x * 0.0031 + t * 2.2 + r.phase) * height * r.amp
      + Math.sin(x * 0.0067 - t * 1.4 + r.phase * 2) * height * r.amp * 0.32
    const fan = Math.sin(x * r.twist + t * 1.8 + r.phase) * (0.65 + 0.35 * Math.sin(x * 0.0011 - t * 0.9))
    return centre + s * fan * height * r.spread * 2
  }
  return {
    resize() {},
    draw(ctx, width, height, time, _dt, palette) {
      ctx.lineCap = 'round'
      const styles = strokeStyles(ctx, width, palette)
      ribbons.forEach((r, index) => {
        for (let i = 0; i < STRANDS; i++) {
          const s = i / (STRANDS - 1) - 0.5
          ctx.strokeStyle = styles[index]![i]!
          ctx.lineWidth = i === Math.floor(STRANDS / 2) ? 1.4 : 0.9
          ctx.beginPath()
          for (let x = -STEP; x <= width + STEP; x += STEP) {
            const y = strandY(r, x, s, height, time)
            if (x === -STEP) ctx.moveTo(x, y)
            else ctx.lineTo(x, y)
          }
          ctx.stroke()
        }
      })

      if (time >= nextBead) {
        const ribbon = Math.floor(Math.random() * ribbons.length)
        beads.push({ ribbon, strand: Math.floor(STRANDS * (0.3 + Math.random() * 0.4)), start: time, speed: 150 + Math.random() * 90 })
        nextBead = time + 1.6 + Math.random() * 2.4
      }
      beads = beads.filter(bead => (time - bead.start) * bead.speed < width + 80)
      for (const bead of beads) {
        const r = ribbons[bead.ribbon]!
        const travelled = (time - bead.start) * bead.speed
        const x = r.pace > 0 ? travelled - 40 : width + 40 - travelled
        const y = strandY(r, x, bead.strand / (STRANDS - 1) - 0.5, height, time)
        const fade = Math.sin(Math.PI * Math.min(1, Math.max(0, (x + 40) / (width + 80))))
        const tint = r.tint === 'accent' ? palette.accent : palette.accent2
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 16)
        glow.addColorStop(0, rgba(tint, (palette.dark ? 0.95 : 0.8) * fade))
        glow.addColorStop(0.3, rgba(tint, (palette.dark ? 0.35 : 0.25) * fade))
        glow.addColorStop(1, rgba(tint, 0))
        ctx.fillStyle = glow
        ctx.beginPath()
        ctx.arc(x, y, 16, 0, Math.PI * 2)
        ctx.fill()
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

const SCENES = { threads: threadsScene, tide: tideScene }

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
