import { Button, Icon, IconButton } from '../ui/index.ts'

export function DriveSearch({ value, onChange, placeholder }: {
  value: string
  onChange: (next: string) => void
  placeholder: string
}) {
  return (
    <div className="fl-drive-search">
      <Icon name="search" size={16} />
      <input className="fl-input" value={value} onChange={e => onChange(e.target.value)}
        maxLength={200} placeholder={placeholder} aria-label={placeholder} />
      {value && <IconButton icon="close" size="sm" label="Clear search" onClick={() => onChange('')} />}
    </div>
  )
}

export function DrivePager({ page, hasMore, onChange }: {
  page: number
  hasMore: boolean
  onChange: (next: number) => void
}) {
  if (!page && !hasMore) return null
  return (
    <nav aria-label="Document pages" className="fl-drive-pager">
      <Button size="sm" disabled={!page} icon="chevronLeft" onClick={() => onChange(page - 1)}>Previous</Button>
      Page {page + 1}
      <Button size="sm" disabled={!hasMore} trailingIcon="chevronRight" onClick={() => onChange(page + 1)}>Next</Button>
    </nav>
  )
}
