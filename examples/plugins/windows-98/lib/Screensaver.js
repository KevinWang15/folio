import React, { useEffect, useRef } from 'react'

const h = React.createElement
const FRAME_DURATION = 1000 / 15
const PIXEL_RATIO = 3
const FLAG = [
  '.....rrrrr...ggggg.....',
  '...rrrrrrrr.gggggggg...',
  '..rrrrrrrrrggggggggg...',
  '..rrrrrrrrrggggggggg...',
  '...rrrrrrr.ggggggg.....',
  '....rrrrr..ggggg.......',
  '.....rrr....ggg.........',
  '........................',
  '.....bbbbb...yyyyy......',
  '...bbbbbbbb.yyyyyyyy....',
  '..bbbbbbbbbyyyyyyyyy....',
  '..bbbbbbbbbyyyyyyyyy....',
  '...bbbbbbb.yyyyyyy......',
  '....bbbbb..yyyyy........',
  '.....bbb....yyy..........',
]
const FLAG_WIDTH = Math.max(...FLAG.map(row => row.length))
const COLORS = { r: '#ff0000', g: '#00ff00', b: '#0000ff', y: '#ffff00' }

export function FlyingWindows({ onExit }) {
  const canvasRef = useRef(null)
  const rootRef = useRef(null)

  useEffect(() => {
    rootRef.current?.focus()
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    let frame = 0
    let lastTime = -FRAME_DURATION
    // The screensaver's own box: the window below the desktop app's title bar.
    const root = rootRef.current
    let width = Math.max(160, Math.ceil(root.clientWidth / PIXEL_RATIO))
    let height = Math.max(120, Math.ceil(root.clientHeight / PIXEL_RATIO))
    const logos = Array.from({ length: 14 }, (_, index) => {
      const scale = index % 4 === 0 ? 2 : 1
      return {
        x: Math.floor(Math.random() * Math.max(1, width - FLAG_WIDTH * scale)),
        y: Math.floor(Math.random() * Math.max(1, height - FLAG.length * scale)),
        dx: (index % 2 ? 1 : -1) * (index % 3 === 0 ? 2 : 1),
        dy: (index % 3 ? 1 : -1) * (index % 5 === 0 ? 2 : 1),
        scale,
      }
    })

    const resize = () => {
      const nextWidth = Math.max(160, Math.ceil(root.clientWidth / PIXEL_RATIO))
      const nextHeight = Math.max(120, Math.ceil(root.clientHeight / PIXEL_RATIO))
      if (canvas.width === nextWidth && canvas.height === nextHeight) return
      width = nextWidth
      height = nextHeight
      canvas.width = width
      canvas.height = height
      context.imageSmoothingEnabled = false
    }

    const drawLogo = logo => {
      for (let row = 0; row < FLAG.length; row++) {
        for (let column = 0; column < FLAG[row].length; column++) {
          const pixel = FLAG[row][column]
          if (pixel === '.') continue
          context.fillStyle = COLORS[pixel]
          context.fillRect(logo.x + column * logo.scale, logo.y + row * logo.scale, logo.scale, logo.scale)
        }
      }
    }

    const draw = timestamp => {
      if (timestamp - lastTime >= FRAME_DURATION) {
        lastTime = timestamp
        context.fillStyle = '#000'
        context.fillRect(0, 0, width, height)
        for (const logo of logos) {
          const logoWidth = FLAG_WIDTH * logo.scale
          const logoHeight = FLAG.length * logo.scale
          logo.x += logo.dx
          logo.y += logo.dy
          if (logo.x <= 0 || logo.x + logoWidth >= width) {
            logo.dx *= -1
            logo.x = Math.max(0, Math.min(width - logoWidth, logo.x))
          }
          if (logo.y <= 0 || logo.y + logoHeight >= height) {
            logo.dy *= -1
            logo.y = Math.max(0, Math.min(height - logoHeight, logo.y))
          }
          drawLogo(logo)
        }
      }
      frame = requestAnimationFrame(draw)
    }

    resize()
    const observer = new ResizeObserver(resize)
    observer.observe(document.documentElement)
    draw(0)
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
    }
  }, [])

  return h('div', {
    className: 'w98-screensaver',
    role: 'dialog',
    'aria-label': 'Flying Windows screen saver. Move the pointer or press a key to exit.',
    tabIndex: -1,
    ref: rootRef,
    onPointerDown: onExit,
    onPointerMove: onExit,
    onKeyDown: onExit,
  }, h('canvas', { ref: canvasRef, 'aria-hidden': true }))
}
