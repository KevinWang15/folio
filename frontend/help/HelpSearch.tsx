import { msg } from '../i18n/messages.ts'
import { useEffect, useId, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { useNavigate } from 'react-router'
import { helpPath, searchHelp, type HelpSearchHit } from '#shared/help.ts'
import { cx } from '../lib/utils.ts'
import { floatingHost, Icon } from '../ui/index.ts'
import { helpCatalog } from './catalog.ts'

const MAX_RESULTS = 8
const RESULTS_WIDTH = 440
const EDGE = 12

/** `text` with the query's words in <mark>. */
function marked(text: string, query: string): ReactNode {
  const words = query.trim().split(/\s+/).filter(word => word.length >= 2).map(word => word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  if (!words.length) return text
  return text.split(new RegExp(`(${words.join('|')})`, 'gi')).map((part, i) => i % 2 ? <mark key={i}>{part}</mark> : part)
}

/**
 * Searches every page and heading as you type; `/` focuses it from anywhere on a Help page. Opening a result
 * passes the query's longest word to the page, which highlights it.
 */
export function HelpSearch({ onOpen }: { onOpen?: () => void }) {
  const navigate = useNavigate()
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(0)
  const input = useRef<HTMLInputElement>(null)
  const field = useRef<HTMLDivElement>(null)
  const [focused, setFocused] = useState(false)
  // Where the field is on screen: the results float in their own layer below it, so the narrow, scrolling
  // side column can't clip them.
  const [rect, setRect] = useState<DOMRect | null>(null)
  const place = () => setRect(field.current?.getBoundingClientRect() ?? null)
  const listId = useId()
  const hits = useMemo(() => searchHelp(helpCatalog.searchItems, query).slice(0, MAX_RESULTS), [query])
  const open = focused && query.trim() !== '' && rect !== null

  useEffect(() => {
    if (!open) return
    window.addEventListener('resize', place)
    window.addEventListener('scroll', place, true)
    return () => {
      window.removeEventListener('resize', place)
      window.removeEventListener('scroll', place, true)
    }
  }, [open])

  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (event.key !== '/' || event.ctrlKey || event.metaKey || event.altKey) return
      if (target?.closest('input, textarea, select, [contenteditable="true"]')) return
      event.preventDefault()
      input.current?.focus()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  const openHit = (hit: HelpSearchHit) => {
    navigate(helpPath(hit.item.slug, hit.item.hash), { state: { term: hit.term } })
    setQuery('')
    input.current?.blur()
    onOpen?.()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === 'ArrowDown') { event.preventDefault(); setActive(i => Math.min(i + 1, hits.length - 1)) }
    else if (event.key === 'ArrowUp') { event.preventDefault(); setActive(i => Math.max(i - 1, 0)) }
    else if (event.key === 'Enter' && hits[active]) { event.preventDefault(); openHit(hits[active]) }
    else if (event.key === 'Escape') { setQuery(''); input.current?.blur() }
  }

  return (
    <div className="fl-help-search">
      <div className="fl-help-search__field" ref={field}>
        <Icon name="search" size={15} />
        <input ref={input} type="search" value={query} placeholder={msg('Search Help')} aria-label={msg('Search Help')}
          role="combobox" aria-expanded={open} aria-controls={listId} aria-autocomplete="list"
          aria-activedescendant={open && hits[active] ? `${listId}-${active}` : undefined}
          onFocus={() => { setFocused(true); place() }} onBlur={() => setFocused(false)}
          onChange={event => { setQuery(event.target.value); setActive(0); place() }} onKeyDown={onKeyDown} />
        <kbd aria-hidden="true">/</kbd>
      </div>
      {open && createPortal(
        <ul id={listId} role="listbox" className="fl-help-search__results" aria-label={msg('Results')} style={{
          '--top': `${rect.bottom + 6}px`,
          '--left': `${Math.max(EDGE, Math.min(rect.left, window.innerWidth - RESULTS_WIDTH - EDGE))}px`,
          '--width': `${Math.min(RESULTS_WIDTH, window.innerWidth - 2 * EDGE)}px`,
        } as CSSProperties}>
          {hits.length === 0 && <li className="fl-help-search__empty">{msg('No pages match “{query}”.', { query: query.trim() })}</li>}
          {hits.map((hit, i) => (
            <li key={hit.item.id} id={`${listId}-${i}`} role="option" aria-selected={i === active}
              className={cx(i === active && 'is-active')} onMouseEnter={() => setActive(i)}
              onMouseDown={event => { event.preventDefault(); openHit(hit) }}>
              <strong>{marked(hit.item.title, query)}</strong>
              <span className="fl-help-search__crumbs">{hit.item.crumbs}</span>
              <span className="fl-help-search__snippet">{marked(hit.snippet, query)}</span>
            </li>
          ))}
        </ul>,
        floatingHost(),
      )}
    </div>
  )
}
