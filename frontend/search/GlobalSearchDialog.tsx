import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { searchPath, type HighlightedText, type SearchResults, type SearchType } from '#shared/search.ts'
import { api, ApiError } from '../api.ts'
import { hasHooks, runAsyncHook, usePluginRegistryVersion } from '../plugins/registry.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Badge, Icon, Modal } from '../ui/index.ts'
import { formatRelativeTime } from '../lib/utils.ts'

function HighlightRuns({ runs }: { runs: HighlightedText }) {
  return (
    <>
      {runs.map((run, i) =>
        run.match ? <mark key={i} className="fl-hl">{run.text}</mark> : <span key={i}>{run.text}</span>,
      )}
    </>
  )
}

const KIND_ICON = {
  document: 'file',
  space: 'book',
  comment: 'comment',
  org: 'org',
} as const

const KIND_LABEL: Record<SearchType | 'all', string> = {
  get all() { return msg('All') },
  get document() { return msg('Docs') },
  get space() { return msg('Spaces') },
  get comment() { return msg('Comments') },
  get org() { return msg('Orgs') },
}

function GlobalSearchBody({ onClose }: { onClose: () => void }) {
  const navigate = useNavigate()
  const pluginVersion = usePluginRegistryVersion()
  const inputRef = useRef<HTMLInputElement>(null)
  const optionRefs = useRef<Array<HTMLButtonElement | null>>([])
  const listboxId = useId()

  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<SearchType | 'all'>('all')
  const [results, setResults] = useState<SearchResults | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    const t = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(t)
  }, [])

  useEffect(() => {
    const trimmed = query.trim()
    if (!trimmed) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      setError(null)
      try {
        const type = typeFilter === 'all' ? undefined : typeFilter
        let res = await api<SearchResults>(searchPath({ q: trimmed, type, limit: 24 }), { signal: controller.signal })
        if (hasHooks('search.results')) {
          res = await runAsyncHook('search.results', { query: trimmed, type, results: res }, i => i.results)
        }
        if (controller.signal.aborted) return
        setResults(res)
        setSelectedIndex(0)
      } catch (err) {
        if (controller.signal.aborted) return
        setError(err instanceof ApiError ? err.message : msg('Search is temporarily unavailable.'))
      } finally {
        if (!controller.signal.aborted) setLoading(false)
      }
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [query, typeFilter, pluginVersion])

  const hits = results?.hits ?? []

  useEffect(() => {
    if (hits.length === 0) return
    optionRefs.current[selectedIndex]?.scrollIntoView({ block: 'nearest' })
  }, [selectedIndex, hits.length])

  const availableFilters: Array<SearchType | 'all'> = ['all', ...(results?.availableTypes ?? (['document', 'space', 'comment', 'org'] as const))]

  const openHit = (url: string) => {
    onClose()
    navigate(url)
  }

  const activeDescendant = hits[selectedIndex] ? `${listboxId}-opt-${selectedIndex}` : undefined

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid var(--fl-border)', paddingBottom: 10 }}>
        <Icon name="search" size={18} className="fl-muted" />
        <input
          ref={inputRef}
          role="combobox"
          aria-expanded={hits.length > 0}
          aria-controls={listboxId}
          aria-activedescendant={activeDescendant}
          aria-autocomplete="list"
          aria-label={msg('Search documents, spaces, and comments')}
          className="fl-input fl-search-input"
          placeholder={msg('Search documents, spaces, comments across English & Chinese…')}
          value={query}
          onChange={e => {
            const next = e.target.value
            setQuery(next)
            setError(null)
            if (!next.trim()) {
              setResults(null)
              setLoading(false)
              setSelectedIndex(0)
            }
          }}
          onKeyDown={e => {
            if (e.key === 'ArrowDown') {
              e.preventDefault()
              setSelectedIndex(i => Math.min(Math.max(0, hits.length - 1), i + 1))
            } else if (e.key === 'ArrowUp') {
              e.preventDefault()
              setSelectedIndex(i => Math.max(0, i - 1))
            } else if (e.key === 'Home' && hits.length > 0) {
              e.preventDefault()
              setSelectedIndex(0)
            } else if (e.key === 'End' && hits.length > 0) {
              e.preventDefault()
              setSelectedIndex(hits.length - 1)
            } else if (e.key === 'Enter' && hits[selectedIndex]) {
              e.preventDefault()
              openHit(hits[selectedIndex].url)
            }
          }}
        />
        {loading && <span className="fl-spinner" aria-hidden="true" />}
        <span className="fl-kbd">Esc</span>
      </div>

      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', gap: 4 }}>
          {availableFilters.map(kind => (
            <button
              key={kind}
              type="button"
              aria-pressed={typeFilter === kind}
              className={`fl-btn fl-btn--sm ${typeFilter === kind ? 'fl-btn--primary' : 'fl-btn--ghost'}`}
              onClick={() => setTypeFilter(kind)}
            >
              {KIND_LABEL[kind]}
            </button>
          ))}
        </div>
        {results?.semanticEnabled && (
          <Badge tone="accent">
            <Icon name="sparkles" size={12} /> {msg('Cross-lingual Semantic Active')}</Badge>
        )}
      </div>

      {error && <Alert tone="danger">{error}</Alert>}

      <div
        id={listboxId}
        role="listbox"
        aria-label={msg('Search results')}
        style={{ maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}
      >
        {!query.trim() ? (
          <div className="fl-muted fl-small" style={{ padding: '24px 12px', textAlign: 'center' }}>
            {msg('Type keywords or a natural-language question in any language to search authorized docs, spaces, and discussions.')}</div>
        ) : hits.length === 0 && !loading && !error ? (
          <div className="fl-muted fl-small" style={{ padding: '24px 12px', textAlign: 'center' }}>
            {msg('No matching documents found for “{query}”.', { query })}
          </div>
        ) : (
          hits.map((hit, idx) => (
            <button
              key={`${hit.kind}-${hit.id}`}
              id={`${listboxId}-opt-${idx}`}
              ref={el => { optionRefs.current[idx] = el }}
              type="button"
              role="option"
              aria-selected={idx === selectedIndex}
              onClick={() => openHit(hit.url)}
              onMouseEnter={() => setSelectedIndex(idx)}
              style={{
                display: 'flex',
                flexDirection: 'column',
                gap: 4,
                textAlign: 'left',
                padding: '10px 12px',
                borderRadius: 'var(--fl-radius-sm)',
                border: '1px solid transparent',
                background: idx === selectedIndex ? 'var(--fl-accent-soft)' : 'transparent',
                cursor: 'pointer',
                font: 'inherit',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <Icon name={KIND_ICON[hit.kind]} size={15} />
                <strong style={{ fontSize: '0.9rem', color: 'var(--fl-text)' }}>
                  <HighlightRuns runs={hit.titleHighlight} />
                </strong>
                {hit.spaceName && hit.kind !== 'space' && <Badge>{hit.spaceName}</Badge>}
                {hit.semanticMatch && <Badge tone="accent">{msg('Semantic')}</Badge>}
                {hit.updatedAt && (
                  <span className="fl-faint" style={{ marginLeft: 'auto', fontSize: '0.75rem' }}>
                    {formatRelativeTime(hit.updatedAt)}
                  </span>
                )}
              </div>
              {hit.snippet.length > 0 && (
                <p className="fl-muted" style={{ fontSize: '0.8rem', lineHeight: 1.45, marginLeft: 23 }}>
                  <HighlightRuns runs={hit.snippet} />
                </p>
              )}
            </button>
          ))
        )}
      </div>
    </div>
  )
}

export function GlobalSearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { session } = useSession()
  const userId = session?.user?.id ?? 'anon'

  return (
    <Modal open={open} onClose={onClose} variant="search" ariaLabel={msg('Global search')}>
      {open && <GlobalSearchBody key={userId} onClose={onClose} />}
    </Modal>
  )
}
