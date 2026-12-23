import { useEffect, useRef, useState } from 'react'
import { useNavigate } from 'react-router'
import { searchPath, type HighlightedText, type SearchResults, type SearchType } from '#shared/search.ts'
import { api } from '../api.ts'
import { hasHooks, runAsyncHook } from '../plugins/registry.ts'
import { Badge, Icon, Modal } from '../ui/index.ts'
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

export function GlobalSearchDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const navigate = useNavigate()
  const inputRef = useRef<HTMLInputElement>(null)
  const [query, setQuery] = useState('')
  const [typeFilter, setTypeFilter] = useState<SearchType | 'all'>('all')
  const [results, setResults] = useState<SearchResults | null>(null)
  const [loading, setLoading] = useState(false)
  const [selectedIndex, setSelectedIndex] = useState(0)

  useEffect(() => {
    if (!open) return
    const t = setTimeout(() => inputRef.current?.focus(), 20)
    return () => clearTimeout(t)
  }, [open])

  useEffect(() => {
    if (!open) return
    const trimmed = query.trim()
    if (!trimmed) return
    const controller = new AbortController()
    const timer = setTimeout(async () => {
      setLoading(true)
      try {
        const type = typeFilter === 'all' ? undefined : typeFilter
        let res = await api<SearchResults>(searchPath({ q: trimmed, type, limit: 24 }), { signal: controller.signal })
        if (hasHooks('search.results')) {
          res = await runAsyncHook('search.results', { query: trimmed, type, results: res }, i => i.results)
        }
        setResults(res)
        setSelectedIndex(0)
      } catch {
        // Abort or search unavailable
      } finally {
        setLoading(false)
      }
    }, 160)
    return () => {
      clearTimeout(timer)
      controller.abort()
    }
  }, [open, query, typeFilter])

  const hits = results?.hits ?? []

  const openHit = (url: string) => {
    onClose()
    navigate(url)
  }

  return (
    <Modal open={open} onClose={onClose} variant="search">
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 10, borderBottom: '1px solid var(--fl-border)', paddingBottom: 10 }}>
          <Icon name="search" size={18} className="fl-muted" />
          <input
            ref={inputRef}
            className="fl-input"
            style={{ border: 0, boxShadow: 'none', padding: 0, height: 28, fontSize: '0.98rem' }}
            placeholder="Search documents, spaces, comments across English & Chinese…"
            value={query}
            onChange={e => {
              const next = e.target.value
              setQuery(next)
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
              } else if (e.key === 'Enter' && hits[selectedIndex]) {
                e.preventDefault()
                openHit(hits[selectedIndex].url)
              }
            }}
          />
          {loading && <span className="fl-spinner" />}
          <span className="fl-kbd">Esc</span>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap' }}>
          <div style={{ display: 'flex', gap: 4 }}>
            {(['all', 'document', 'space', 'comment', 'org'] as const).map(kind => (
              <button
                key={kind}
                type="button"
                className={`fl-btn fl-btn--sm ${typeFilter === kind ? 'fl-btn--primary' : 'fl-btn--ghost'}`}
                onClick={() => setTypeFilter(kind)}
              >
                {kind === 'all' ? 'All' : kind === 'document' ? 'Docs' : kind === 'space' ? 'Spaces' : kind === 'comment' ? 'Comments' : 'Orgs'}
              </button>
            ))}
          </div>
          {results?.semanticEnabled && (
            <Badge tone="accent">
              <Icon name="sparkles" size={12} /> Cross-lingual Semantic Active
            </Badge>
          )}
        </div>

        <div style={{ maxHeight: 390, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 4 }}>
          {!query.trim() ? (
            <div className="fl-muted fl-small" style={{ padding: '24px 12px', textAlign: 'center' }}>
              Type keywords or a natural-language question in any language to search authorized docs, spaces, and discussions.
            </div>
          ) : hits.length === 0 && !loading ? (
            <div className="fl-muted fl-small" style={{ padding: '24px 12px', textAlign: 'center' }}>
              No matching documents found for "{query}".
            </div>
          ) : (
            hits.map((hit, idx) => (
              <button
                key={`${hit.kind}-${hit.id}`}
                type="button"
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
                  {hit.spaceName && <Badge>{hit.spaceName}</Badge>}
                  {hit.semanticMatch && <Badge tone="accent">Semantic</Badge>}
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
    </Modal>
  )
}
