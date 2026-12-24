import { useEffect, useLayoutEffect, useRef, type MouseEvent } from 'react'
import { createPortal } from 'react-dom'
import { api } from '../api.ts'
import { ACCENTS, switchAccent, switchTheme, useAccent, useTheme, type AccentName, type ThemeMode } from '../lib/theme.ts'
import { cx } from '../lib/utils.ts'
import { Icon, type IconName } from '../ui/index.ts'

const THEME_OPTIONS: readonly { id: ThemeMode; label: string; icon: IconName }[] = [
  { id: 'system', label: 'Auto', icon: 'monitor' },
  { id: 'light', label: 'Light', icon: 'sun' },
  { id: 'dark', label: 'Dark', icon: 'moon' },
]

export function AppearanceControls({
  persist = false,
  compact = false,
}: {
  persist?: boolean
  compact?: boolean
}) {
  const theme = useTheme()
  const accent = useAccent()
  const activeAccentLabel = ACCENTS.find(a => a.id === accent)?.label ?? 'Indigo'

  const handleTheme = (mode: ThemeMode, e: MouseEvent<HTMLButtonElement>) => {
    switchTheme(mode, { x: e.clientX, y: e.clientY })
    if (persist) {
      void api('/api/settings', { method: 'PATCH', body: { theme: mode } }).catch(() => undefined)
    }
  }

  const handleAccent = (id: AccentName, e: MouseEvent<HTMLButtonElement>) => {
    switchAccent(id, { x: e.clientX, y: e.clientY })
    if (persist) {
      void api('/api/settings', { method: 'PATCH', body: { accent: id } }).catch(() => undefined)
    }
  }

  return (
    <div className={cx('fl-appearance', compact && 'fl-appearance--compact')}>
      <div className="fl-appearance__group">
        <div className="fl-appearance__head">
          <span className="fl-appearance__label">Theme</span>
        </div>
        <div className="fl-theme-seg" role="radiogroup" aria-label="Color theme">
          {THEME_OPTIONS.map(opt => {
            const active = theme === opt.id
            return (
              <button
                key={opt.id}
                type="button"
                role="radio"
                aria-checked={active}
                className="fl-theme-seg__btn"
                onClick={e => handleTheme(opt.id, e)}
              >
                <Icon name={opt.icon} size={13} />
                <span>{opt.label}</span>
              </button>
            )
          })}
        </div>
      </div>

      <div className="fl-appearance__group">
        <div className="fl-appearance__head">
          <span className="fl-appearance__label">Accent</span>
          <span className="fl-appearance__value">{activeAccentLabel}</span>
        </div>
        <div className="fl-swatches" role="radiogroup" aria-label="Accent color">
          {ACCENTS.map(item => {
            const active = accent === item.id
            return (
              <button
                key={item.id}
                type="button"
                role="radio"
                className="fl-swatch"
                data-fl-accent={item.id}
                title={item.label}
                aria-label={item.label}
                aria-checked={active}
                onClick={e => handleAccent(item.id, e)}
              >
                {active && <Icon name="check" size={12} strokeWidth={2.7} />}
              </button>
            )
          })}
        </div>
      </div>
    </div>
  )
}

function AppearancePopoverBody({
  anchor,
  persist,
  onClose,
}: {
  anchor: HTMLElement
  persist: boolean
  onClose: () => void
}) {
  const panelRef = useRef<HTMLDivElement>(null)
  const onCloseRef = useRef(onClose)
  useEffect(() => { onCloseRef.current = onClose })

  useLayoutEffect(() => {
    const position = () => {
      const el = panelRef.current
      if (!el || !anchor.isConnected) return
      const rect = anchor.getBoundingClientRect()
      const width = el.offsetWidth || 264
      const height = el.offsetHeight || 152
      const pad = 10
      const left = Math.max(pad, Math.min(rect.right - width, window.innerWidth - width - pad))
      const top = Math.max(pad, Math.min(rect.bottom + 6, window.innerHeight - height - pad))
      el.style.left = `${left}px`
      el.style.top = `${top}px`
    }
    position()
    window.addEventListener('resize', position)
    window.addEventListener('scroll', position, true)
    return () => {
      window.removeEventListener('resize', position)
      window.removeEventListener('scroll', position, true)
    }
  }, [anchor])

  useEffect(() => {
    const onPointerDown = (e: PointerEvent) => {
      const target = e.target as Node
      if (panelRef.current?.contains(target) || anchor.contains(target)) return
      onCloseRef.current()
    }
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return
      e.preventDefault()
      e.stopPropagation()
      onCloseRef.current()
      if (anchor.isConnected) requestAnimationFrame(() => anchor.focus())
    }
    window.addEventListener('pointerdown', onPointerDown, true)
    window.addEventListener('keydown', onKeyDown, true)
    return () => {
      window.removeEventListener('pointerdown', onPointerDown, true)
      window.removeEventListener('keydown', onKeyDown, true)
    }
  }, [anchor])

  return createPortal(
    <div
      ref={panelRef}
      role="dialog"
      aria-label="Appearance"
      className="fl-appearance-popover"
    >
      <AppearanceControls persist={persist} compact />
    </div>,
    document.body,
  )
}

export function AppearancePopover({
  anchor,
  persist,
  onClose,
}: {
  anchor: HTMLElement | null
  persist: boolean
  onClose: () => void
}) {
  if (!anchor) return null
  return <AppearancePopoverBody anchor={anchor} persist={persist} onClose={onClose} />
}
