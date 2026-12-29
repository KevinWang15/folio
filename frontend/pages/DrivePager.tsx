import { msg } from '../i18n/messages.ts'
import { Button } from '../ui/index.ts'

export function DrivePager({ page, hasMore, onChange }: {
  page: number
  hasMore: boolean
  onChange: (next: number) => void
}) {
  if (!page && !hasMore) return null
  return (
    <nav aria-label={msg('Document pages')} className="fl-drive-pager">
      <Button size="sm" disabled={!page} icon="chevronLeft" onClick={() => onChange(page - 1)}>{msg('Previous')}</Button>
      {msg('Page {number}', { number: page + 1 })}
      <Button size="sm" disabled={!hasMore} trailingIcon="chevronRight" onClick={() => onChange(page + 1)}>{msg('Next')}</Button>
    </nav>
  )
}
