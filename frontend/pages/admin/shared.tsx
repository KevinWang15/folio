import { msg } from '../../i18n/messages.ts'
import { useEffect, useState } from 'react'
import { PEOPLE_PATH, type PersonLookupItem } from '#shared/access.ts'
import { searchPath, type SearchHit, type SearchResults } from '#shared/search.ts'
import { api } from '../../api.ts'
import { Avatar, Badge, Button, Field } from '../../ui/index.ts'

export function DocumentPicker({ value, onChange, label = msg('Document') }: {
  value: string
  onChange: (docId: string) => void
  label?: string
}) {
  const [query, setQuery] = useState('')
  const [hits, setHits] = useState<SearchHit[]>([])
  const [selectedTitle, setSelectedTitle] = useState<string | null>(null)

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api<SearchResults>(searchPath({ q: trimmed, type: 'document', limit: 8 }), { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setHits(res.hits) })
        .catch(() => { if (!abort.signal.aborted) setHits([]) })
    }, 180)
    return () => {
      clearTimeout(timer)
      abort.abort()
    }
  }, [query])

  const visibleHits = query.trim() ? hits : []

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
                setHits([])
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
  const [results, setResults] = useState<{ query: string; items: PersonLookupItem[] }>()
  useEffect(() => {
    if (value) return
    const abort = new AbortController()
    const timer = setTimeout(() => {
      void api<{ items: PersonLookupItem[] }>(PEOPLE_PATH + '?q=' + encodeURIComponent(query.trim()), { signal: abort.signal })
        .then(res => { if (!abort.signal.aborted) setResults({ query, items: res.items }) })
        .catch(() => { if (!abort.signal.aborted) setResults({ query, items: [] }) })
    }, 160)
    return () => { clearTimeout(timer); abort.abort() }
  }, [query, value])
  const items = (results?.items ?? []).filter(item => kinds.includes(item.kind)).slice(0, 8)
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
          {results && results.query === query && !items.length && <p className="fl-muted fl-small">{msg('No matching people or groups.')}</p>}
        </div>
      )}
    </Field>
  )
}
