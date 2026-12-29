import React, { useEffect, useRef, useState } from 'react'

const h = React.createElement
const PAINT_KEY = 'paint'
const WIDTH = 720
const HEIGHT = 480
const COLORS = [
  '#000000', '#808080', '#800000', '#808000', '#008000', '#008080', '#000080', '#800080',
  '#808040', '#004040', '#0080ff', '#004080', '#8000ff', '#804000', '#ffffff', '#c0c0c0',
  '#ff0000', '#ffff00', '#00ff00', '#00ffff', '#0000ff', '#ff00ff', '#ffff80', '#00ff80',
  '#80ffff', '#8080ff', '#ff0080', '#ff8040',
]
const TOOLS = [
  ['pencil', 'Pencil'],
  ['brush', 'Brush'],
  ['eraser', 'Eraser'],
  ['line', 'Line'],
  ['rectangle', 'Rectangle'],
  ['ellipse', 'Ellipse'],
]

function pointFor(event, canvas) {
  const rect = canvas.getBoundingClientRect()
  return {
    x: (event.clientX - rect.left) * canvas.width / rect.width,
    y: (event.clientY - rect.top) * canvas.height / rect.height,
  }
}

function segment(context, from, to, color, size) {
  context.strokeStyle = color
  context.lineWidth = size
  context.lineCap = 'round'
  context.lineJoin = 'round'
  context.beginPath()
  context.moveTo(from.x, from.y)
  context.lineTo(to.x, to.y)
  context.stroke()
}

function shape(context, tool, from, to, color, size) {
  context.strokeStyle = color
  context.lineWidth = size
  context.lineCap = 'butt'
  context.beginPath()
  if (tool === 'line') {
    context.moveTo(from.x, from.y)
    context.lineTo(to.x, to.y)
  } else if (tool === 'rectangle') {
    context.rect(Math.min(from.x, to.x), Math.min(from.y, to.y), Math.abs(to.x - from.x), Math.abs(to.y - from.y))
  } else {
    context.ellipse((from.x + to.x) / 2, (from.y + to.y) / 2, Math.abs(to.x - from.x) / 2, Math.abs(to.y - from.y) / 2, 0, 0, Math.PI * 2)
  }
  context.stroke()
}

export function Paint({ ctx }) {
  const canvasRef = useRef(null)
  const drawingRef = useRef(null)
  const historyRef = useRef([])
  const [loaded, setLoaded] = useState(false)
  const [tool, setTool] = useState('brush')
  const [foreground, setForeground] = useState('#000000')
  const [background, setBackground] = useState('#ffffff')
  const [size, setSize] = useState(3)
  const [position, setPosition] = useState(null)
  const [undoCount, setUndoCount] = useState(0)

  // The saved picture comes back before anything can be drawn, so nothing drawn is painted over or lost.
  useEffect(() => {
    let alive = true
    const context = canvasRef.current.getContext('2d', { willReadFrequently: true })
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, WIDTH, HEIGHT)
    void (async () => {
      const saved = await ctx.storage.get(PAINT_KEY)
      if (saved) {
        const image = new Image()
        image.src = saved
        await image.decode()
        if (alive) context.drawImage(image, 0, 0)
      }
      if (alive) setLoaded(true)
    })()
    return () => { alive = false }
  }, [ctx])

  const persist = () => ctx.storage.set(PAINT_KEY, canvasRef.current.toDataURL('image/png'))

  // Freehand tools draw as the pointer moves: the eraser in the background color, wider than the brush.
  const freehand = tool === 'pencil' || tool === 'brush' || tool === 'eraser'
  const stroke = (context, from, to) => {
    const color = tool === 'eraser' ? background : foreground
    const width = tool === 'pencil' ? 1 : tool === 'eraser' ? size * 4 : size
    segment(context, from, to, color, width)
  }

  const remember = image => {
    historyRef.current.push(image)
    if (historyRef.current.length > 20) historyRef.current.shift()
    setUndoCount(historyRef.current.length)
  }

  const undo = () => {
    const previous = historyRef.current.pop()
    canvasRef.current.getContext('2d').putImageData(previous, 0, 0)
    setUndoCount(historyRef.current.length)
    persist()
  }

  const clear = () => {
    const canvas = canvasRef.current
    const context = canvas.getContext('2d')
    remember(context.getImageData(0, 0, WIDTH, HEIGHT))
    context.fillStyle = '#ffffff'
    context.fillRect(0, 0, WIDTH, HEIGHT)
    persist()
  }

  const download = () => {
    const link = document.createElement('a')
    link.download = 'untitled.png'
    link.href = canvasRef.current.toDataURL('image/png')
    link.click()
  }

  const start = event => {
    if (!loaded || event.button !== 0 || !event.isPrimary) return
    const canvas = canvasRef.current
    const point = pointFor(event, canvas)
    const context = canvas.getContext('2d')
    const before = context.getImageData(0, 0, WIDTH, HEIGHT)
    remember(before)
    drawingRef.current = { pointerId: event.pointerId, start: point, last: point, before }
    canvas.setPointerCapture(event.pointerId)
    if (freehand) stroke(context, point, { x: point.x + 0.01, y: point.y })
    event.preventDefault()
  }

  const move = event => {
    const canvas = canvasRef.current
    const point = pointFor(event, canvas)
    setPosition(point)
    const drawing = drawingRef.current
    if (!drawing || drawing.pointerId !== event.pointerId) return
    const context = canvas.getContext('2d')
    if (freehand) {
      stroke(context, drawing.last, point)
    } else {
      context.putImageData(drawing.before, 0, 0)
      shape(context, tool, drawing.start, point, foreground, size)
    }
    drawing.last = point
    event.preventDefault()
  }

  const finish = event => {
    if (drawingRef.current?.pointerId !== event.pointerId) return
    drawingRef.current = null
    if (canvasRef.current.hasPointerCapture(event.pointerId)) canvasRef.current.releasePointerCapture(event.pointerId)
    persist()
  }

  return h('div', { className: 'w98-paint' },
    h('div', { className: 'w98-paint-menu', role: 'toolbar', 'aria-label': 'Paint commands' },
      h('button', { type: 'button', onClick: clear, disabled: !loaded }, 'New'),
      h('button', { type: 'button', onClick: undo, disabled: undoCount === 0 }, 'Undo'),
      h('button', { type: 'button', onClick: download }, 'Save PNG')),
    h('div', { className: 'w98-paint-body' },
      h('div', { className: 'w98-paint-tools', role: 'toolbar', 'aria-label': 'Paint tools' },
        TOOLS.map(([name, label]) => h('button', {
          type: 'button',
          key: name,
          className: tool === name ? 'w98-paint-tool-active' : '',
          'aria-pressed': tool === name,
          onClick: () => setTool(name),
        }, label)),
        h('label', { htmlFor: 'w98-paint-size' }, 'Line size'),
        h('select', { id: 'w98-paint-size', value: size, onChange: event => setSize(Number(event.target.value)) },
          [1, 2, 3, 5, 8, 12].map(value => h('option', { key: value, value }, `${value}px`)))),
      h('div', { className: 'w98-paint-canvas-area' },
        h('canvas', {
          className: 'w98-paint-canvas',
          ref: canvasRef,
          width: WIDTH,
          height: HEIGHT,
          role: 'img',
          'aria-label': 'Paint canvas',
          tabIndex: 0,
          onPointerDown: start,
          onPointerMove: move,
          onPointerUp: finish,
          onPointerCancel: finish,
          onPointerLeave: () => { if (!drawingRef.current) setPosition(null) },
        }))),
    h('div', { className: 'w98-paint-palette', role: 'group', 'aria-label': 'Paint colors' },
      h('div', { className: 'w98-paint-current-colors', title: 'Foreground and background colors' },
        h('span', { className: 'w98-paint-background-color', style: { background } }),
        h('span', { className: 'w98-paint-foreground-color', style: { background: foreground } })),
      h('div', { className: 'w98-paint-colors' }, COLORS.map(color => h('button', {
        type: 'button',
        key: color,
        className: 'w98-paint-color',
        style: { '--w98-paint-color': color },
        'aria-label': `${color} foreground; right-click for background`,
        onClick: () => setForeground(color),
        onContextMenu: event => { event.preventDefault(); setBackground(color) },
      })))),
    h('div', { className: 'w98-paint-status' },
      h('span', null, `${TOOLS.find(([name]) => name === tool)[1]} · ${size}px`),
      h('span', null, position ? `${Math.round(position.x)}, ${Math.round(position.y)}px` : '720 × 480')))
}
