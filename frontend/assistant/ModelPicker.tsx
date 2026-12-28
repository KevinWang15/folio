import { msg } from '../i18n/messages.ts'
import { autoUpdate, flip, offset, size, useFloating } from '@floating-ui/react-dom'
import { useId, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react'
import { Button, Icon, IconButton } from '../ui/index.ts'

interface ModelPickerProps {
  id: string
  value: string
  placeholder?: string
  models: string[]
  loading: boolean
  onChange: (value: string) => void
  discover: () => Promise<string[] | undefined>
}

// Keep the filter separate from the editable ID. A saved value must never hide other models.
export function ModelPicker({ id, value, placeholder, models, loading, onChange, discover }: ModelPickerProps) {
  const menuId = useId()
  const trigger = useRef<HTMLButtonElement>(null)
  const filter = useRef<HTMLInputElement>(null)
  const list = useRef<HTMLDivElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [query, setQuery] = useState('')
  const [cursor, setCursor] = useState(0)
  const open = expanded && models.length > 0
  const selected = value.trim()
  const term = query.trim().toLowerCase()
  const matches = term ? models.filter(model => model.toLowerCase().includes(term)) : models

  const { refs: { setReference, setFloating }, floatingStyles, isPositioned } = useFloating({
    open,
    placement: 'bottom-start',
    whileElementsMounted: autoUpdate,
    middleware: [
      offset(6),
      flip({ padding: 8 }),
      size({
        padding: 8,
        apply({ availableHeight, rects, elements }) {
          const { style } = elements.floating
          style.width = `${rects.reference.width}px`
          // Keep the search field still when filtering a menu that opened upwards.
          if (!style.height) style.height = `${Math.min(300, elements.floating.offsetHeight)}px`
          style.maxHeight = `${Math.max(0, availableHeight)}px`
        },
      }),
    ],
  })

  const show = async (refresh = false) => {
    const options = refresh || !models.length ? await discover() : models
    if (!options?.length) return
    setQuery('')
    setCursor(Math.max(0, options.indexOf(selected)))
    setExpanded(true)
  }

  const close = () => {
    setExpanded(false)
    trigger.current?.focus({ preventScroll: true })
  }

  const select = (model: string) => {
    onChange(model)
    close()
  }

  useLayoutEffect(() => {
    if (open && isPositioned) filter.current?.focus({ preventScroll: true })
  }, [open, isPositioned])

  useLayoutEffect(() => {
    if (!open || !isPositioned) return
    const row = list.current?.children[cursor]
    row?.scrollIntoView({ block: 'nearest' })
  }, [open, isPositioned, cursor, query])

  const navigate = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'Enter') {
      event.preventDefault()
      if (matches[cursor]) select(matches[cursor])
    } else if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
      event.preventDefault()
      const direction = event.key === 'ArrowDown' ? 1 : -1
      if (matches.length) setCursor(index => (index + direction + matches.length) % matches.length)
    }
  }

  return (
    <div
      className="fl-model-picker"
      onBlur={event => {
        if (!event.currentTarget.contains(event.relatedTarget)) setExpanded(false)
      }}
      onKeyDown={event => {
        if (open && event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          close()
        }
      }}
    >
      <div className="fl-ai-input" ref={setReference}>
        <input
          id={id}
          className="fl-ai-input__bare"
          autoComplete="off"
          spellCheck={false}
          value={value}
          placeholder={placeholder}
          onFocus={() => setExpanded(false)}
          onChange={event => onChange(event.target.value)}
          onKeyDown={event => {
            if (event.key !== 'ArrowDown' || event.nativeEvent.isComposing) return
            event.preventDefault()
            trigger.current?.click()
          }}
        />
        <Button
          ref={trigger}
          size="sm"
          variant="ghost"
          aria-haspopup="dialog"
          aria-expanded={open}
          aria-controls={open ? menuId : undefined}
          busy={loading}
          onMouseDown={event => { if (open) event.preventDefault() }}
          onClick={() => open ? close() : show()}
        >
          {msg('List models')} {!loading && <Icon name="chevronDown" size={14} />}
        </Button>
      </div>
      {open && (
        <div
          id={menuId}
          role="dialog"
          aria-label={msg('Choose a model')}
          ref={setFloating}
          className="fl-model-menu"
          style={{ ...floatingStyles, visibility: isPositioned ? 'visible' : 'hidden' }}
        >
          <div className="fl-model-menu__search">
            <Icon name="search" size={15} />
            <input
              ref={filter}
              role="combobox"
              aria-label={msg('Filter models')}
              aria-autocomplete="list"
              aria-controls={`${menuId}-list`}
              aria-expanded="true"
              aria-activedescendant={matches[cursor] ? `${menuId}-${cursor}` : undefined}
              autoComplete="off"
              spellCheck={false}
              placeholder={msg('Filter models…')}
              value={query}
              onChange={event => { setQuery(event.target.value); setCursor(0) }}
              onKeyDown={navigate}
            />
            <span className="fl-small" role="status">{matches.length}</span>
            <IconButton
              label={msg('Refresh models')}
              icon="refresh"
              size="sm"
              onMouseDown={event => event.preventDefault()}
              onClick={() => show(true)}
            />
          </div>
          <div ref={list} id={`${menuId}-list`} role="listbox" aria-label={msg('Models')} className="fl-model-menu__list">
            {matches.map((model, index) => (
              <div
                key={model}
                id={`${menuId}-${index}`}
                role="option"
                aria-selected={model === selected}
                data-active={cursor === index || undefined}
                onMouseDown={event => event.preventDefault()}
                onClick={() => select(model)}
              >
                <span>{model}</span>
                {model === selected && <Icon name="check" size={16} />}
              </div>
            ))}
          </div>
          {!matches.length && <p role="status">{msg('No matching models. You can enter a custom ID in the field.')}</p>}
        </div>
      )}
    </div>
  )
}
