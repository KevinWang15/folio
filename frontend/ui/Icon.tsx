import { useId, type SVGProps } from 'react'
import { cx } from '../lib/utils.ts'
import { ICONS, type IconName } from './icons.ts'

export type { IconName } from './icons.ts'

export function Icon({
  name,
  size = 16,
  className,
  ...rest
}: { name: IconName; size?: number } & Omit<SVGProps<SVGSVGElement>, 'width' | 'height'>) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.8}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={cx('fl-icon', className)}
      {...rest}
    >
      <path d={ICONS[name]} />
    </svg>
  )
}

/** Custom Folio folded-page geometric emblem. */
export function FolioMark({ size = 24 }: { size?: number }) {
  const gradId = useId()
  return (
    <svg width={size} height={size} viewBox="0 0 28 28" fill="none" aria-hidden="true" className="fl-icon">
      <defs>
        <linearGradient id={gradId} x1="2" y1="2" x2="26" y2="26" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="var(--fl-brand-from)" />
          <stop offset="55%" stopColor="var(--fl-brand-mid)" />
          <stop offset="100%" stopColor="var(--fl-brand-to)" />
        </linearGradient>
      </defs>
      <rect width="28" height="28" rx="7" fill={`url(#${gradId})`} />
      <path d="M8.5 7.5h8l4 4v9a1 1 0 0 1-1 1h-11a1 1 0 0 1-1-1v-12a1 1 0 0 1 1-1z" fill="rgba(255,255,255,0.92)" />
      <path d="M16.5 7.5v4h4" stroke="var(--fl-brand-mid)" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M10.5 14h6.5M10.5 17.5h4.5" stroke="var(--fl-brand-mid)" strokeWidth="1.6" strokeLinecap="round" />
    </svg>
  )
}
