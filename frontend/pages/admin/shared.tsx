import { msg } from '../../i18n/messages.ts'
import { useState } from 'react'
import type { PersonLookupItem } from '#shared/access.ts'
import { searchPath, type SearchResults } from '#shared/search.ts'
import { useResource } from '../../lib/useResource.ts'
import { Avatar, Badge, Button, Field } from '../../ui/index.ts'
import { usePeopleLookup } from '../../workspace/usePeopleLookup.ts'

export function DocumentPicker({ value, onChange, label = msg('Document') }: {
  value: string
  onChange: (docId: string) => void
  label?: string
}) {
  const [query, setQuery] = useState('')
  const [selectedTitle, setSelectedTitle] = useState<string | null>(null)
  const trimmed = query.trim()
  const search = useResource<SearchResults>(trimmed && !selectedTitle ? searchPath({ q: trimmed, type: 'document', limit: 8 }) : null, { debounce: 160 })
  const visibleHits = trimmed ? search.data?.hits ?? [] : []

  return (
    <div className="fl-doc-picker">
      <Field label={label} hint={msg('Search by title or paste a document UUID.')}>
        <input
          className="fl-input"
          placeholder={msg('Search document title or paste UUID…')}
          value={selectedTitle ?? (query || value)}
          onChange={e => {
            const next = e.target.value
            setSelectedTitle(null)
            setQuery(next)
            if (/^[0-9a-f-]{36}$/i.test(next.trim())) onChange(next.trim())
            else if (!next.trim()) onChange('')
          }}
        />
      </Field>
      {visibleHits.length > 0 && !selectedTitle && (
        <div className="fl-doc-picker__hits">
          {visibleHits.map(hit => (
            <button
              key={hit.id}
              type="button"
              className="fl-menu__item"
              onClick={() => {
                onChange(hit.id)
                setSelectedTitle(`${hit.title}${hit.spaceName ? ` (${hit.spaceName})` : ''}`)
              }}
            >
              <strong>{hit.title}</strong>
              {hit.spaceName && <Badge>{hit.spaceName}</Badge>}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}

// Finds people and groups through the directory lookup. Admins without
// user.read can still pick a subject this way.
export function SubjectPicker({ label, value, onChange, kinds = ['user', 'group'] }: {
  label: string
  value: PersonLookupItem | null
  onChange: (subject: PersonLookupItem | null) => void
  kinds?: readonly PersonLookupItem['kind'][]
}) {
  const [query, setQuery] = useState('')
  const lookup = usePeopleLookup(value ? null : query)
  const items = (lookup.items ?? []).filter(item => kinds.includes(item.kind)).slice(0, 8)
  return (
    <Field label={label}>
      {value ? (
        <div className="fl-subject">
          <Avatar name={value.name} src={value.avatar} size={24} shape={value.kind === 'group' ? 'square' : 'circle'} />
          <strong>{value.name}</strong>
          <span className="fl-faint">{value.kind === 'group' ? msg('Group') : '@' + value.handle}</span>
          <Button size="sm" variant="ghost" onClick={() => onChange(null)}>{msg('Change')}</Button>
        </div>
      ) : (
        <div className="fl-doc-picker">
          <input className="fl-input" autoFocus placeholder={msg('Search people and groups…')} value={query} onChange={e => setQuery(e.target.value)} />
          {!!items.length && <div className="fl-doc-picker__hits" role="listbox">
            {items.map(item => (
              <button key={item.kind + item.id} type="button" role="option" aria-selected="false" className="fl-menu__item" onClick={() => onChange(item)}>
                <Avatar name={item.name} src={item.avatar} size={22} shape={item.kind === 'group' ? 'square' : 'circle'} />
                <strong>{item.name}</strong>
                <span className="fl-faint">{item.kind === 'group' ? msg('Group') : '@' + item.handle}</span>
              </button>
            ))}
          </div>}
          {(lookup.error || (lookup.items && !items.length)) && <p className="fl-muted fl-small">{lookup.error ?? msg('No matching people or groups.')}</p>}
        </div>
      )}
    </Field>
  )
}

