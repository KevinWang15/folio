import { useState, type ButtonHTMLAttributes, type ReactNode } from 'react'
import { avatarColor, copyToClipboard, cx, initials } from '../lib/utils.ts'
import { Icon, type IconName } from './Icon.tsx'

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: 'default' | 'primary' | 'ghost' | 'danger' | 'danger-solid'
  size?: 'sm' | 'md' | 'lg'
  icon?: IconName
  trailingIcon?: IconName
  busy?: boolean
  block?: boolean
}

export function Button({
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
      type={type}
      disabled={disabled || busy}
      className={cx(
        'fl-btn',
        variant !== 'default' && `fl-btn--${variant}`,
        size !== 'md' && `fl-btn--${size}`,
        block && 'fl-btn--block',
        className,
      )}
      {...rest}
    >
      {busy ? <span className="fl-spinner" /> : icon ? <Icon name={icon} size={size === 'sm' ? 14 : 15} /> : null}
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
} & Omit<ButtonHTMLAttributes<HTMLButtonElement>, 'aria-label'>) {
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
  const [copied, setCopied] = useState(false)
  return (
    <Button
      size={size}
      icon={copied ? 'check' : 'copy'}
      onClick={async () => {
        if (await copyToClipboard(value)) {
          setCopied(true)
          setTimeout(() => setCopied(false), 1600)
        }
      }}
    >
      {copied ? 'Copied' : label}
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
    <span className={cx('fl-sync-badge', `fl-sync-badge--${state}`)} role="status">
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
  return (
    <div className="fl-segmented" role="group" aria-label={ariaLabel}>
      {options.map(opt => (
        <button
          key={opt.value}
          type="button"
          className="fl-segmented__btn"
          aria-pressed={opt.value === value}
          disabled={opt.disabled}
          onClick={() => onChange(opt.value)}
        >
          {opt.icon && <Icon name={opt.icon} size={13} />}
          <span>{opt.label}</span>
        </button>
      ))}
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
  return (
    <div role="alert" className={cx('fl-alert', `fl-alert--${tone}`)}>
      <Icon name="alert" size={16} />
      <div style={{ flex: 1 }}>{children}</div>
    </div>
  )
}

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
  return (
    <label className="fl-field">
      <span className="fl-field__label">{label}</span>
      {children}
      {hint && <span className="fl-field__hint">{hint}</span>}
      {error && <span className="fl-field__error">{error}</span>}
    </label>
  )
}
