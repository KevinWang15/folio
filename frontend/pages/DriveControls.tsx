import { Button } from '../ui/index.ts'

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
