import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'
import { showModalWithToasts } from '../ui/floatingHost.ts'
import { IconButton } from '../ui/index.ts'

export interface LightboxImage {
  src: string
  name: string
  alt?: string
}

interface ImageLightboxProps {
  images: readonly LightboxImage[]
  index: number | null
  onIndexChange: (next: number | null) => void
}

const MIN_ZOOM = 1
const MAX_ZOOM = 5
const ZOOM_STEP = 1.25

/**
 * Full-viewport modal `<dialog>` image viewer with multi-image navigation, pointer/wheel zoom,
 * drag-to-pan, 90° rotation, and keyboard shortcuts (`←`/`→`, `+`/`-`/`0`, `R`/`Shift+R`, `Esc`).
 */
export function ImageLightbox({ images, index, onIndexChange }: ImageLightboxProps) {
  const open = index !== null && images[index] !== undefined
  const dialogRef = useRef<HTMLDialogElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const titleId = useId()

  const [view, setView] = useState({ zoom: 1, x: 0, y: 0 })
  const [angle, setAngle] = useState(0)
  const [natural, setNatural] = useState<{ w: number; h: number } | null>(null)
  const [failed, setFailed] = useState(false)
  const [dragging, setDragging] = useState(false)
  const dragRef = useRef<{ id: number; startX: number; startY: number; origX: number; origY: number } | null>(null)
  const [shownIndex, setShownIndex] = useState(index)

  if (index !== shownIndex) {
    setShownIndex(index)
    setView({ zoom: 1, x: 0, y: 0 })
    setAngle(0)
    setNatural(null)
    setFailed(false)
    setDragging(false)
  }

  useEffect(() => {
    dragRef.current = null
  }, [index])

  useEffect(() => {
    const dialog = dialogRef.current
    if (!dialog) return
    if (open) {
      return showModalWithToasts(dialog)
    } else if (dialog.open) {
      dialog.close()
    }
  }, [open])

  useEffect(() => {
    const stage = stageRef.current
    if (!open || !stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      const factor = Math.exp(-event.deltaY * (event.deltaMode === 1 ? 0.05 : 0.0015))
      setView(prev => {
        const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * factor))
        return nextZoom <= 1.01
          ? { zoom: nextZoom, x: 0, y: 0 }
          : { ...prev, zoom: nextZoom }
      })
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [open])

  const { zoom, x: offsetX, y: offsetY } = view
  const image = open ? images[index] : undefined
  const many = images.length > 1
  const close = () => onIndexChange(null)
  const step = (delta: 1 | -1) => {
    if (index !== null && many) {
      onIndexChange((index + delta + images.length) % images.length)
    }
  }
  const zoomBy = (factor: number) => {
    setView(prev => {
      const nextZoom = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, prev.zoom * factor))
      return nextZoom <= 1.01
        ? { zoom: nextZoom, x: 0, y: 0 }
        : { ...prev, zoom: nextZoom }
    })
  }
  const resetView = () => {
    setView({ zoom: 1, x: 0, y: 0 })
  }

  const onKeyDown = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return
    if (event.key === 'ArrowLeft') step(-1)
    else if (event.key === 'ArrowRight') step(1)
    else if (event.key === '+' || event.key === '=') zoomBy(ZOOM_STEP)
    else if (event.key === '-' || event.key === '_') zoomBy(1 / ZOOM_STEP)
    else if (event.key === '0') resetView()
    else if (event.key === 'r') setAngle(a => a + 90)
    else if (event.key === 'R') setAngle(a => a - 90)
    else return
    event.preventDefault()
  }

  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    if (zoom <= 1.01) {
      if (event.target === event.currentTarget) close()
      return
    }
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    dragRef.current = {
      id: event.pointerId,
      startX: event.clientX,
      startY: event.clientY,
      origX: offsetX,
      origY: offsetY,
    }
    setDragging(true)
  }

  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const drag = dragRef.current
    if (!drag || drag.id !== event.pointerId) return
    setView(prev => ({
      ...prev,
      x: drag.origX + (event.clientX - drag.startX),
      y: drag.origY + (event.clientY - drag.startY),
    }))
  }

  const endDrag = () => {
    dragRef.current = null
    setDragging(false)
  }

  return (
    <dialog
      ref={dialogRef}
      className="fl-lightbox"
      aria-labelledby={titleId}
      onCancel={e => {
        e.preventDefault()
        close()
      }}
      onKeyDown={onKeyDown}
    >
      {image && index !== null && (
        <>
          <header className="fl-lightbox__head">
            <div className="fl-lightbox__title" aria-live="polite">
              {many && <span className="fl-lightbox__count">{index + 1} / {images.length}</span>}
              <h2 id={titleId}>{image.name}</h2>
              {natural && <span className="fl-lightbox__meta">{natural.w} × {natural.h}</span>}
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
              <a
                href={image.src}
                target="_blank"
                rel="noopener noreferrer"
                className="fl-btn fl-btn--sm fl-btn--ghost"
                style={{ color: '#e2e8f0' }}
              >
                {msg('Open original')}</a>
              <IconButton icon="close" label={msg('Close image viewer')} onClick={close} />
            </div>
          </header>

          <div className="fl-lightbox__body">
            {many && (
              <IconButton
                className="fl-lightbox__nav"
                icon="chevronLeft"
                label={msg('Previous image')}
                onClick={() => step(-1)}
              />
            )}

            <div
              ref={stageRef}
              className={`fl-lightbox__stage ${zoom > 1.01 ? 'is-pannable' : ''} ${dragging ? 'is-dragging' : ''}`}
              onPointerDown={onPointerDown}
              onPointerMove={onPointerMove}
              onPointerUp={endDrag}
              onPointerCancel={endDrag}
            >
              {failed ? (
                <p style={{ color: '#cbd5e1' }}>{msg('Could not load this image.')}</p>
              ) : (
                <img
                  key={`${index}:${image.src}`}
                  src={image.src}
                  alt={image.alt ?? image.name}
                  draggable={false}
                  style={{
                    transform: `translate(${offsetX}px, ${offsetY}px) rotate(${angle}deg) scale(${zoom})`,
                  }}
                  onLoad={e => setNatural({ w: e.currentTarget.naturalWidth, h: e.currentTarget.naturalHeight })}
                  onError={() => setFailed(true)}
                  onDoubleClick={() => {
                    if (zoom > 1.01) resetView()
                    else setView(prev => ({ ...prev, zoom: 2 }))
                  }}
                />
              )}
            </div>

            {many && (
              <IconButton
                className="fl-lightbox__nav"
                icon="chevronRight"
                label={msg('Next image')}
                onClick={() => step(1)}
              />
            )}
          </div>

          <div className="fl-lightbox__tools" role="group" aria-label={msg('Zoom and rotate')}>
            <IconButton icon="zoomOut" label={msg('Zoom out')} size="sm" disabled={zoom <= MIN_ZOOM} onClick={() => zoomBy(1 / ZOOM_STEP)} />
            <button type="button" className="fl-lightbox__zoom-btn" onClick={resetView} title={msg('Reset zoom (0)')}>
              {Math.round(zoom * 100)}%
            </button>
            <IconButton icon="zoomIn" label={msg('Zoom in')} size="sm" disabled={zoom >= MAX_ZOOM} onClick={() => zoomBy(ZOOM_STEP)} />
            <span className="fl-lightbox__sep" aria-hidden="true" />
            <IconButton icon="rotateCcw" label={msg('Rotate left (Shift+R)')} size="sm" onClick={() => setAngle(a => a - 90)} />
            <IconButton icon="rotateCw" label={msg('Rotate right (R)')} size="sm" onClick={() => setAngle(a => a + 90)} />
          </div>
        </>
      )}
    </dialog>
  )
}
