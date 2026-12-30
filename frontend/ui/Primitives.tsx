import { msg } from '../i18n/messages.ts'
import {
  createContext,
  useContext,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type AriaAttributes,
  type ComponentPropsWithRef,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from 'react'
import { withBase } from '../lib/base.ts'
import { avatarColor, copyToClipboard, cx, initials } from '../lib/utils.ts'
import { Icon, type IconName } from './Icon.tsx'
import { usePendingAction } from './usePendingAction.ts'

interface ActionButtonProps extends ComponentPropsWithRef<'button'> {
  /** Use the same key for controls which trigger the same operation. */
  actionKey?: string
  /** Keep a menu trigger visibly busy after its menu closes. */
  showSharedBusy?: boolean
  busy?: boolean
  leading?: ReactNode
}

/** Return the request promise from onClick to lock the control until it settles. */
export function ActionButton({
  actionKey, showSharedBusy, busy, leading, disabled, onClick, children, type = 'button', ...rest
}: ActionButtonProps) {
  const pending = usePendingAction(actionKey)
  const working = busy || pending.initiatedHere || (showSharedBusy && pending.busy)
  return (
    <button
      {...rest}
      type={type}
      disabled={disabled || busy || pending.busy}
      aria-busy={working || undefined}
      onClick={onClick && (event => pending.run(() => onClick(event)))}
    >
      {working ? <span className="fl-spinner" aria-hidden="true" /> : leading}
      {children}
    </button>
  )
}

interface ButtonProps extends ActionButtonProps {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'danger-solid'
  size?: 'sm' | 'md' | 'lg'
  icon?: IconName
  trailingIcon?: IconName
  block?: boolean
}

export function Button({
  ref,
  variant = 'default',
  size = 'md',
  icon,
  trailingIcon,
  block = false,
  className,
  children,
  ...rest
}: ButtonProps) {
  return (
    <ActionButton
      ref={ref}
      leading={icon && <Icon name={icon} size={size === 'sm' ? 14 : 15} />}
      className={cx(
        'fl-btn',
        variant !== 'default' && `fl-btn--${variant}`,
        size !== 'md' && `fl-btn--${size}`,
        block && 'fl-btn--block',
        className,
      )}
      {...rest}
    >
      {children}
      {trailingIcon && <Icon name={trailingIcon} size={size === 'sm' ? 14 : 15} />}
    </ActionButton>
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
} & Omit<ActionButtonProps, 'aria-label'>) {
  return (
    <ActionButton
      type={type}
      aria-label={label}
      title={rest.title ?? label}
      className={cx(
        'fl-btn fl-btn--icon',
        variant !== 'default' && `fl-btn--${variant}`,
        size !== 'md' && `fl-btn--${size}`,
        className,
      )}
      leading={<Icon name={icon} size={size === 'sm' ? 14 : 16} />}
      {...rest}
    />
  )
}

export function SearchField({ value, onChange, placeholder, maxLength = 200 }: {
  value: string
  onChange: (next: string) => void
  placeholder: string
  maxLength?: number
}) {
  const input = useRef<HTMLInputElement>(null)
  return (
    <div className="fl-search-field">
      <Icon name="search" size={16} />
      <TextInput ref={input} value={value} onChange={e => onChange(e.target.value)}
        maxLength={maxLength} placeholder={placeholder} aria-label={placeholder} />
      {value && <IconButton icon="close" size="sm" label={msg('Clear search')} onClick={() => { onChange(''); input.current?.focus() }} />}
    </div>
  )
}

export function LoadingStatus({ children }: { children: ReactNode }) {
  return (
    <div className="fl-row fl-muted fl-loading" role="status">
      <span className="fl-spinner fl-spinner--lg" aria-hidden="true" />
      {children}
    </div>
  )
}

export function CopyButton({ value, label = msg('Copy'), size = 'sm' }: { value: string; label?: string; size?: 'sm' | 'md' }) {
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
      {state === 'copied' ? msg('Copied') : state === 'failed' ? msg('Copy failed') : label}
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
  const label = state === 'saving' ? msg('Saving…') : state === 'saved' ? msg('Saved') : msg('Save failed')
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
  shape = 'circle',
  soft = false,
  title,
}: {
  name: string
  src?: string
  color?: string
  size?: number
  shape?: 'circle' | 'square'
  soft?: boolean
  title?: string
}) {
  const [failedSrc, setFailedSrc] = useState<string | null>(null)
  const resolvedSrc = src ? (src.startsWith('/') ? withBase(src) : src) : undefined
  const tint = color ?? avatarColor(name)
  const showImage = Boolean(resolvedSrc) && failedSrc !== resolvedSrc
  return (
    <span
      className={cx('fl-avatar', shape === 'square' && 'fl-avatar--square', soft && 'fl-avatar--soft', showImage && 'fl-avatar--image')}
      title={title ?? name}
      style={{ '--size': `${size}px`, '--tint': tint } as CSSProperties}
    >
      {showImage && resolvedSrc
        ? <img src={resolvedSrc} alt={name} draggable={false} onError={() => setFailedSrc(resolvedSrc)} />
        : initials(name)}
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
          className="fl-avatar fl-avatar--more"
          style={{ '--size': `${size}px` } as CSSProperties}
          title={people.slice(max).map(p => p.name).join(', ')}
        >
          +{extra}
        </span>
      )}
    </div>
  )
}

/**
 * Where arrow keys, Home and End move in a row of options, skipping disabled ones: the index of the option
 * to select, or undefined when the key doesn't move. `vertical` also takes the up and down arrows.
 */
function rovingTarget(key: string, options: readonly { disabled?: boolean }[], index: number, vertical: boolean): number | undefined {
  const enabled = options.flatMap((option, idx) => (option.disabled ? [] : [idx]))
  const pos = enabled.indexOf(index)
  if (enabled.length < 2 || pos < 0) return undefined
  if (key === 'ArrowRight' || (vertical && key === 'ArrowDown')) return enabled[(pos + 1) % enabled.length]
  if (key === 'ArrowLeft' || (vertical && key === 'ArrowUp')) return enabled[(pos - 1 + enabled.length) % enabled.length]
  if (key === 'Home') return enabled[0]
  if (key === 'End') return enabled.at(-1)
  return undefined
}

export function Segmented<T extends string>({
  value,
  onChange,
  options,
  ariaLabel,
}: {
  /** `null` selects nothing, as when a choice stands for several values that differ. */
  value: T | null
  onChange: (next: T) => void
  options: ReadonlyArray<{ value: T; label: string; icon?: IconName; disabled?: boolean }>
  ariaLabel?: string
}) {
  const btnRefs = useRef<Array<HTMLButtonElement | null>>([])
  // With nothing selected, Tab still reaches the group through its first option.
  const selected = options.findIndex(opt => opt.value === value && !opt.disabled)
  const tabStop = selected >= 0 ? selected : options.findIndex(opt => !opt.disabled)

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = rovingTarget(e.key, options, index, true)
    if (next === undefined) return
    e.preventDefault()
    onChange(options[next]!.value)
    btnRefs.current[next]?.focus()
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
            aria-label={opt.icon ? opt.label : undefined}
            title={opt.icon ? opt.label : undefined}
            tabIndex={idx === tabStop ? 0 : -1}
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
  items: ReadonlyArray<{ value: T; label: string; icon?: IconName; count?: number | null; disabled?: boolean }>
  ariaLabel?: string
  className?: string
}) {
  const tabRefs = useRef<Array<HTMLButtonElement | null>>([])

  const onKeyDown = (e: KeyboardEvent<HTMLButtonElement>, index: number) => {
    const next = rovingTarget(e.key, items, index, false)
    if (next === undefined) return
    e.preventDefault()
    onChange(items[next]!.value)
    tabRefs.current[next]?.focus()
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
            {item.count !== undefined && <Badge>{item.count ?? <span aria-hidden="true">…</span>}</Badge>}
          </button>
        )
      })}
    </div>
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
      {action && <div className="fl-empty__action">{action}</div>}
    </div>
  )
}

/** A message with an icon, and optionally an action such as Retry, both lined up with its first line. */
export function Alert({
  tone = 'info',
  action,
  children,
}: {
  tone?: 'info' | 'warning' | 'danger'
  action?: ReactNode
  children: ReactNode
}) {
  const isError = tone === 'danger' || tone === 'warning'
  return (
    <div role={isError ? 'alert' : 'status'} className={cx('fl-alert', `fl-alert--${tone}`)}>
      <span className="fl-alert__icon"><Icon name={tone === 'info' ? 'info' : 'alert'} size={16} /></span>
      <div className="fl-alert__body">{children}</div>
      {action && <div className="fl-alert__action">{action}</div>}
    </div>
  )
}

/** What a Field gives the control inside it: the id its label points at, the ids of its hint and error, and whether it has an error. */
interface FieldControl {
  id: string
  describedBy: string | undefined
  invalid: boolean
}

const FieldContext = createContext<FieldControl | null>(null)

/** A control's props with its Field's id and description filled in. The control's own props win, but a Field's error always marks it invalid. */
function useFieldControl<P extends { id?: string; 'aria-describedby'?: string; 'aria-invalid'?: AriaAttributes['aria-invalid'] }>(props: P): P {
  const field = useContext(FieldContext)
  if (!field) return props
  return {
    ...props,
    id: props.id ?? field.id,
    'aria-describedby': props['aria-describedby'] ?? field.describedBy,
    'aria-invalid': field.invalid || props['aria-invalid'],
  }
}

/**
 * A label above a control, with an optional hint and error under it. The TextInput, Select or TextArea inside, at any
 * depth, takes the label's id and is described by the hint and error. Another control beside it, which the label
 * doesn't name, needs an `id` and `aria-label` of its own.
 */
export function Field({
  label,
  hint,
  error,
  children,
}: {
  label: string
  hint?: string
  error?: string
  children: ReactNode
}) {
  const id = useId()
  const hintId = hint ? `${id}-hint` : undefined
  const errorId = error ? `${id}-error` : undefined
  const describedBy = [errorId, hintId].filter(Boolean).join(' ') || undefined
  const invalid = Boolean(error)
  const control = useMemo(() => ({ id, describedBy, invalid }), [id, describedBy, invalid])

  return (
    <div className="fl-field">
      <label className="fl-field__label" htmlFor={id}>{label}</label>
      <FieldContext value={control}>{children}</FieldContext>
      {hint && <span id={hintId} className="fl-field__hint">{hint}</span>}
      {error && <span id={errorId} className="fl-field__error" role="alert">{error}</span>}
    </div>
  )
}

/** The input types that take typed text. Checkboxes, radios, files and the like are other controls. */
type TextInputType = 'text' | 'email' | 'password' | 'search' | 'url' | 'tel' | 'number' | 'date' | 'datetime-local' | 'month' | 'week' | 'time'

export function TextInput({
  size = 'md',
  className,
  ...rest
}: Omit<ComponentPropsWithRef<'input'>, 'size' | 'type'> & { type?: TextInputType; size?: 'sm' | 'md' }) {
  return <input {...useFieldControl(rest)} className={cx('fl-input', size === 'sm' && 'fl-input--sm', className)} />
}

/** A drop-down list. Its children are `<option>` and `<optgroup>` elements. */
export function Select({
  size = 'md',
  className,
  ...rest
}: Omit<ComponentPropsWithRef<'select'>, 'size'> & { size?: 'sm' | 'md' }) {
  return <select {...useFieldControl(rest)} className={cx('fl-select', size === 'sm' && 'fl-select--sm', className)} />
}

export function TextArea({ className, ...rest }: ComponentPropsWithRef<'textarea'>) {
  return <textarea {...useFieldControl(rest)} className={cx('fl-textarea', className)} />
}

export function Switch({
  checked,
  onChange,
  label,
  disabled = false,
  size = 'md',
}: {
  checked: boolean
  onChange: (next: boolean) => void
  label: string
  disabled?: boolean
  size?: 'sm' | 'md'
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      disabled={disabled}
      className={cx('fl-switch', checked && 'is-on', size === 'sm' && 'fl-switch--sm')}
      onClick={() => onChange(!checked)}
    >
      <span className="fl-switch__thumb" aria-hidden="true" />
    </button>
  )
}
