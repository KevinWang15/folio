import { msg } from '../i18n/messages.ts'
import type { CSSProperties } from 'react'
import type { SharedPage, SharingScope } from '#shared/documents.ts'
import { pageRows } from '../lib/sharedPages.ts'
import { Field } from '../ui/index.ts'

export function SharingScopePicker({ pages, value, onChange }: {
  pages: SharedPage[]
  value: SharingScope
  onChange: (value: SharingScope) => void
}) {
  const { reach = 'self', excludedIds = [] } = value
  const rows = pageRows(pages, excludedIds)
  return (
    <div className="fl-share__stack">
      <Field label={msg('Pages to share')}>
        <select className="fl-select" value={reach}
          onChange={e => onChange({ reach: e.target.value === 'subtree' ? 'subtree' : 'self', excludedIds: [] })}>
          <option value="self">{msg('This page only')}</option>
          <option value="subtree">{msg('This page and its subpages')}</option>
        </select>
      </Field>
      {reach === 'subtree' && rows.length > 1 && (
        <details className="fl-share__branches">
          <summary>{msg('{count} of {total} pages selected · Choose branches', { count: rows.filter(row => row.included).length, total: rows.length })}</summary>
          <div>
            {rows.map(page => (
              <label key={page.id} style={{ '--depth': Math.min(page.depth, 8) } as CSSProperties}>
                <input type="checkbox" checked={page.included} disabled={page.blocked || !page.depth}
                  onChange={e => onChange({ reach, excludedIds: e.target.checked
                    ? excludedIds.filter(id => id !== page.id) : [...excludedIds, page.id] })} />
                {page.title}
              </label>
            ))}
          </div>
        </details>
      )}
      <span className="fl-small fl-muted">
        {msg('Includes all attached files, even files outside the text.')} {reach === 'subtree' && msg('New subpages are included automatically. Unchecking a page excludes its whole branch.')}
      </span>
    </div>
  )
}
