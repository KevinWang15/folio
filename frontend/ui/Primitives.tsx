import {
  cloneElement,
  isValidElement,
  useEffect,
  useId,
  useRef,
  useState,
  type ComponentPropsWithRef,
  type KeyboardEvent,
  type ReactElement,
  type ReactNode,
} from 'react'
import { avatarColor, copyToClipboard, cx, initials } from '../lib/utils.ts'
import { FieldContext } from './fieldContext.ts'
import { Icon, type IconName } from './Icon.tsx'

export interface ButtonProps extends ComponentPropsWithRef<'button'> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'danger-solid'
  size?: 'sm' | 'md' | 'lg'
  icon?: IconName
  trailingIcon?: IconName
  busy?: boolean
  block?: boolean
}

export function Button({
  ref,
  variant = 'default',
  size = 'md',
  icon,
  trailingIcon,
  busy = false,
  block = false,
  className,
  disabled,
  children,
  type = 'button',
  ...rest
}: ButtonProps) {
  return (
    <button
      ref={ref}
      type={type}
      disabled={disabled || busy}
      aria-busy={busy || undefined}
      className={cx(
        'fl-btn',
        variant !== 'default' && `fl-btn--${variant}`,
        size !== 'md' && `fl-btn--${size}`,
        block && 'fl-btn--block',
        className,
      )}
      {...rest}
    >
      {busy ? <span className="fl-spinner" aria-hidden="true" /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 15} /> : null}
      {children}
      {trailingIcon && <Icon name={trailingIcon} size={size === 'sm' ? 14 : 15} />}
    </button>
  )
}

export function IconButton({
  icon,
  label,
  size = 'md',
  variant = 'ghost',
  className,
  type = 'button',
  ...rest
}: {
  icon: IconName
  label: string
  size?: 'sm' | 'md'
  variant?: 'default' | 'ghost' | 'primary' | 'danger'
} & Omit<ComponentPropsWithRef<'button'>, 'aria-label'>) {
  return (
    <button
      type={type}
      aria-label={label}
      title={rest.title ?? label}
      className={cx(
        'fl-btn fl-btn--icon',
        variant !== 'default' && `fl-btn--${variant}`,
        size !== 'md' && `fl-btn--${size}`,
        className,
      )}
      {...rest}
    >
      <Icon name={icon} size={size === 'sm' ? 14 : 16} />
    </button>
  )
}

export function CopyButton({ value, label = 'Copy', size = 'sm' }: { value: string; label?: string; size?: 'sm' | 'md' }) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  useEffect(() => () => {
    if (timerRef.current) clearTimeout(timerRef.current)
  }, [])

  return (
    <Button
      size={size}
      icon={state === 'copied' ? 'check' : state === 'failed' ? 'alert' : 'copy'}
      onClick={async () => {
        if (timerRef.current) clearTimeout(timerRef.current)
        const ok = await copyToClipboard(value)
        setState(ok ? 'copied' : 'failed')
        timerRef.current = setTimeout(() => setState('idle'), ok ? 1600 : 2400)
      }}
    >
      {state === 'copied' ? 'Copied' : state === 'failed' ? 'Copy failed' : label}
    </Button>
  )
}

export function Badge({
  tone = 'neutral',
  children,
  className,
}: {
  tone?: 'neutral' | 'accent' | 'success' | 'warning' | 'danger'
  children: ReactNode
  className?: string
}) {
  return (
    <span className={cx('fl-badge', tone !== 'neutral' && `fl-badge--${tone}`, className)}>
      {children}
    </span>
  )
}

export function SyncBadge({ state }: { state: 'idle' | 'saving' | 'saved' | 'error' }) {
  if (state === 'idle') return null
  const label = state === 'saving' ? 'Saving…' : state === 'saved' ? 'Saved' : 'Save failed'
  return (
    <span className={cx('fl-sync-badge', `fl-sync-badge--${state}`)} role="status" aria-live="polite">
      <span className="fl-sync-badge__dot" />
      <span>{label}</span>
    </span>
  )
}

export function Avatar({
  name,
  src,
  color,
  size = 26,
  title,
}: {
  name: string
  src?: string
  color?: string
  size?: number
  title?: string
}) {
  return (
    <span
      className="fl-avatar"
      title={title ?? name}
      style={{
        width: size,
        height: size,
        fontSize: Math.max(10, Math.round(size * 0.4)),
        background: color ?? avatarColor(name),
      }}
    >
      {src ? <img src={src} alt={name} /> : initials(name)}
    </span>
  )
}

export function AvatarGroup({
  people,
  max = 4,
  size = 26,
}: {
  people: ReadonlyArray<{ id?: string; name: string; color?: string; avatar?: string }>
  max?: number
  size?: number
}) {
  const shown = people.slice(0, max)
  const extra = people.length - shown.length
  return (
    <div className="fl-avatar-group">
      {shown.map((person, idx) => (
        <Avatar key={person.id ?? `${person.name}-${idx}`} name={person.name} src={person.avatar} color={person.color} size={size} />
      ))}
      {extra > 0 && (
        <span
          className="fl-avatar"
          style={{ width: size, height: size, fontSize: 10, background: 'var(--fl-bg-subtle)', color: 'var(--fl-text-muted)' }}
          title={people.slice(max).map(p => p.name).join(', ')}
        >
          +{extra}
        </span>
      )}
    </div>
  )
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  value: T
  onChange: (next: T) => void
  options: ReadonlyArray<{ value: T; label: string; icon?: IconName; disabled?: boolean }>
  ariaLabel?: string
}) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const enabled = options.map((opt, idx) => ({ opt, idx })).filter(item => !item.opt.disabled)
    if (enabled.length < 2) return
    const pos = enabled.findIndex(item => item.idx === index)
    if (pos < 0) return

    let nextItem: (typeof enabled)[number] | undefined
    if (e.key === 'ArrowRight' || e.key === 'ArrowDown') {
      nextItem = enabled[(pos + 1) % enabled.length]
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') {
      nextItem = enabled[(pos - 1 + enabled.length) % enabled.length]
    } else if (e.key === 'Home') {
      nextItem = enabled[0]
    } else if (e.key === 'End') {
      nextItem = enabled[enabled.length - 1]
    }
    if (!nextItem) return
    e.preventDefault()
    onChange(nextItem.opt.value)
    btnRefs.current[nextItem.idx]?.focus()
  }

  return (
    <div className="fl-segmented" role="radiogroup" aria-label={ariaLabel}>
      {options.map((opt, idx) => {
        const checked = opt.value === value
        return (
          <button
            key={opt.value}
            ref={el => { btnRefs.current[idx] = el }}
            type="button"
            role="radio"
            aria-checked={checked}
            tabIndex={checked ? 0 : -1}
            className="fl-segmented__btn"
            disabled={opt.disabled}
            onClick={() => onChange(opt.value)}
            onKeyDown={e => onKeyDown(e, idx)}
          >
            {opt.icon && <Icon name={opt.icon} size={13} />}
            <span>{opt.label}</span>
          </button>
        )
      })}
    </div>
  )
}

export function Tabs<T extends string>({
  value,
  onChange,
  items,
  ariaLabel,
  className,
}: {
  value: T
  onChange: (next: T) => void
  items: ReadonlyArray<{ value: T; label: string; icon?: IconName; count?: number; disabled?: boolean }>
  ariaLabel?: string
  className?: string
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const enabled = items.map((item, idx) => ({ item, idx })).filter(entry => !entry.item.disabled)
    if (enabled.length < 2) return
    const pos = enabled.findIndex(entry => entry.idx === index)
    if (pos < 0) return

    let next: (typeof enabled)[number] | undefined
    if (e.key === 'ArrowRight') next = enabled[(pos + 1) % enabled.length]
    else if (e.key === 'ArrowLeft') next = enabled[(pos - 1 + enabled.length) % enabled.length]
    else if (e.key === 'Home') next = enabled[0]
    else if (e.key === 'End') next = enabled[enabled.length - 1]
    if (!next) return

    e.preventDefault()
    onChange(next.item.value)
    tabRefs.current[next.idx]?.focus()
  }

  return (
    <div className={cx('fl-tabs', className)} role="tablist" aria-label={ariaLabel}>
      {items.map((item, idx) => {
        const selected = item.value === value
        return (
          <button
            key={item.value}
            ref={el => { tabRefs.current[idx] = el }}
            type="button"
            role="tab"
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            disabled={item.disabled}
            className="fl-tabs__btn"
            onClick={() => onChange(item.value)}
            onKeyDown={e => onKeyDown(e, idx)}
          >
            {item.icon && <Icon name={item.icon} size={14} />}
            <span>{item.label}</span>
            {item.count !== undefined && <Badge>{item.count}</Badge>}
          </button>
        )
      })}
    </div>
  )
}

export function Skeleton({
  width = '100%',
  height = 14,
  radius = 'var(--fl-radius-xs)',
  className,
}: {
  width?: number | string
  height?: number | string
  radius?: number | string
  className?: string
}) {
  return (
    <span
      aria-hidden="true"
      className={cx('fl-skeleton', className)}
      style={{ width, height, borderRadius: radius }}
    />
  )
}

export function EmptyState({
  icon = 'file',
  title,
  description,
  action,
}: {
  icon?: IconName
  title: string
  description?: string
  action?: ReactNode
}) {
  return (
    <div className="fl-empty">
      <Icon name={icon} size={28} />
      <div className="fl-empty__title">{title}</div>
      {description && <div className="fl-empty__desc">{description}</div>}
      {action && <div style={{ marginTop: 6 }}>{action}</div>}
    </div>
  )
}

export function Alert({
  tone = 'info',
  children,
}: {
  tone?: 'info' | 'warning' | 'danger'
  children: ReactNode
}) {
  const isError = tone === 'danger' || tone === 'warning'
  return (
    <div role={isError ? 'alert' : 'status'} className={cx('fl-alert', `fl-alert--${tone}`)}>
      <Icon name={tone === 'info' ? 'info' : 'alert'} size={16} />
      <div style={{ flex: 1 }}>{children}</div>
    </div>
  )
}

export function Field({
  label,
  hint,
  error,
  htmlFor,
  children,
}: {
  label: string
  hint?: string
  error?: string
  htmlFor?: string
  children: ReactNode
}) {
  const autoId = useId()
  const controlId = htmlFor ?? autoId
  const hintId = hint ? `${controlId}-hint` : undefined
  const errorId = error ? `${controlId}-error` : undefined
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined

  let enhancedChild = children
  if (isValidElement(children) && typeof children.type === 'string' && (children.type === 'input' || children.type === 'select' || children.type === 'textarea')) {
    const el = children as ReactElement<Record<string, unknown>>
    enhancedChild = cloneElement(el, {
      id: el.props.id ?? controlId,
      'aria-describedby': el.props['aria-describedby'] ?? describedBy,
      'aria-invalid': error ? true : el.props['aria-invalid'],
    })
  }

  return (
    <FieldContext.Provider value={{ id: controlId, describedBy, invalid: Boolean(error) }}>
      <div className="fl-field">
        <label className="fl-field__label" htmlFor={controlId}>{label}</label>
        {enhancedChild}
        {hint && <span id={hintId} className="fl-field__hint">{hint}</span>}
        {error && <span id={errorId} className="fl-field__error" role="alert">{error}</span>}
      </div>
    </FieldContext.Provider>
  )
}
