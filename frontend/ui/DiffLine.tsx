import { cx } from '../lib/utils.ts'

/** One line of a diff, inside `.fl-diff`: its numbers before and after, and whether it was added or removed. */
export function DiffLine({ type, oldLine, newLine, text }: {
  type: 'context' | 'added' | 'removed'
  oldLine?: number | null
  newLine?: number | null
  text: string
}) {
  return (
    <div className={cx('fl-diff__line', type !== 'context' && `fl-diff__line--${type}`)}>
      <span className="fl-diff__ln">{oldLine ?? ''}</span>
      <span className="fl-diff__ln">{newLine ?? ''}</span>
      <span className="fl-diff__sigil">{type === 'added' ? '+' : type === 'removed' ? '-' : ' '}</span>
      <span>{text}</span>
    </div>
  )
}
