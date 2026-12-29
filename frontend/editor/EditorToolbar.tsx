import { msg } from '../i18n/messages.ts'
import { Fragment, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type Ref } from 'react'
import type { MarkdownEditorCommands, MarkdownEditorHeadingLevel } from 'markora'
import { useListHook } from '../plugins/registry.ts'
import { useActiveDocument } from '../workspace/activeDocument.ts'
import { FloatingMenu, Icon, type IconName, type MenuEntry } from '../ui/index.ts'
import { layoutToolbar, type ToolSlot } from './toolbarLayout.ts'

const headings = [1, 2, 3, 4, 5, 6] as const

export interface ToolbarState {
  heading: MarkdownEditorHeadingLevel | undefined
  bold: boolean
  italic: boolean
  strike: boolean
  code: boolean
  link: boolean
  bulletList: boolean
  orderedList: boolean
  taskList: boolean
  blockquote: boolean
  codeBlock: boolean
  table: boolean
  canUndo: boolean
  canRedo: boolean
}

interface Tool extends ToolSlot {
  icon?: IconName
  label: string
  shortcut?: string
  disabled?: boolean
  pressed?: boolean
  run?: () => void
  menu?: 'style' | 'table'
}

interface Props {
  state: ToolbarState
  execute: (apply: (commands: MarkdownEditorCommands) => void) => void
  onLink: () => void
  onUpload: (kind: 'image' | 'video' | 'file') => void
  findOpen: boolean
  onFind: () => void
  tableButton: Ref<HTMLButtonElement>
}

function moveFocus(event: KeyboardEvent<HTMLDivElement>) {
  if (event.key === 'ArrowDown' && event.target instanceof HTMLButtonElement && event.target.hasAttribute('aria-haspopup')) {
    event.preventDefault()
    event.target.click()
    return
  }
  if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(event.key)) return
  const buttons = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:enabled'))
  const current = buttons.indexOf(event.target as HTMLButtonElement)
  if (current < 0) return
  event.preventDefault()
  const next = event.key === 'Home' ? 0 : event.key === 'End' ? buttons.length - 1
    : (current + (event.key === 'ArrowRight' ? 1 : -1) + buttons.length) % buttons.length
  buttons[next].focus()
}

export function EditorToolbar({ state, execute, onLink, onUpload, findOpen, onFind, tableButton }: Props) {
  const root = useRef<HTMLDivElement>(null)
  const [width, setWidth] = useState(0)
  const [tabStop, setTabStop] = useState('style')
  const [menu, setMenu] = useState<{ name: 'style' | 'table' | 'more'; element: HTMLButtonElement } | null>(null)
  const document = useActiveDocument()
  const plugins = useListHook('editor.toolbarActions', document && { items: [], document })
  useLayoutEffect(() => {
    // Measure before the first paint, so the toolbar never shows a frame with everything folded into More.
    setWidth(Math.floor(root.current!.getBoundingClientRect().width))
    const observer = new ResizeObserver(([entry]) => {
      setWidth(Math.floor(entry.contentRect.width))
      setMenu(null)
    })
    observer.observe(root.current!)
    return () => observer.disconnect()
  }, [])

  const command = (apply: (commands: MarkdownEditorCommands) => void) => () => execute(apply)

  const groups: Tool[][] = [
    [
      { rank: 2, icon: 'undo', label: msg('Undo'), shortcut: 'Z', disabled: !state.canUndo, run: command(c => c.undo()) },
      { rank: 2, icon: 'redo', label: msg('Redo'), shortcut: 'Shift+Z', disabled: !state.canRedo, run: command(c => c.redo()) },
    ],
    [{ rank: 0, wide: true, label: msg('Text style'), menu: 'style' }],
    [
      { rank: 1, icon: 'bold', label: msg('Bold'), shortcut: 'B', pressed: state.bold, run: command(c => c.toggleMark('strong')) },
      { rank: 1, icon: 'italic', label: msg('Italic'), shortcut: 'I', pressed: state.italic, run: command(c => c.toggleMark('em')) },
      { rank: 5, icon: 'strike', label: msg('Strikethrough'), pressed: state.strike, run: command(c => c.toggleMark('strike')) },
      { rank: 5, icon: 'code', label: msg('Inline code'), pressed: state.code, run: command(c => c.toggleMark('code')) },
      { rank: 3, icon: 'link', label: state.link ? msg('Remove link') : msg('Insert link'), pressed: state.link, run: onLink },
    ],
    [
      { rank: 4, icon: 'list', label: msg('Bullet list'), pressed: state.bulletList, run: command(c => c.toggleBulletList()) },
      { rank: 4, icon: 'listOrdered', label: msg('Numbered list'), pressed: state.orderedList, run: command(c => c.toggleOrderedList()) },
      { rank: 4, icon: 'listTodo', label: msg('Task checklist'), pressed: state.taskList, run: command(c => c.toggleTaskList()) },
    ],
    [
      { rank: 7, icon: 'quote', label: msg('Quote'), pressed: state.blockquote, run: command(c => c.toggleBlockquote()) },
      { rank: 7, icon: 'codeBlock', label: msg('Code block'), pressed: state.codeBlock, run: command(c => c.setCodeBlock()) },
      state.table
        ? { rank: 0, icon: 'table', label: msg('Table actions'), menu: 'table' }
        : { rank: 7, icon: 'table', label: msg('Insert table'), run: command(c => c.insertTable({ rows: 3, columns: 3 })) },
    ],
    [
      { rank: 6, icon: 'image', label: msg('Upload image'), run: () => onUpload('image') },
      { rank: 6, icon: 'video', label: msg('Upload video'), run: () => onUpload('video') },
      { rank: 6, icon: 'paperclip', label: msg('Attach file or HTML'), run: () => onUpload('file') },
    ],
    [{ rank: 0, icon: 'search', label: msg('Find in document (Ctrl/Cmd+F)'), pressed: findOpen, run: onFind }],
  ]
  const { visible, hidden, more, button, styleWidth, gap, divider } = layoutToolbar(groups, width, plugins.length > 0)
  const tabKey = (tabStop === 'more' && more) || visible.flat().some(tool => tool.icon === tabStop && !tool.disabled)
    ? tabStop : 'style'
  const styleName = state.heading ? msg('Heading {heading}', { heading: state.heading }) : msg('Paragraph')
  const styleLabel = styleWidth > 80 ? styleName : state.heading ? `H${state.heading}` : msg('Text')
  const toggle = (name: NonNullable<typeof menu>['name'], element: HTMLButtonElement) => {
    setMenu(current => current?.name === name ? null : { name, element })
  }

  const entries = (): MenuEntry[] => {
    if (menu?.name === 'style') {
      return [
        { kind: 'item', id: 'p', label: msg('Paragraph'), radio: true, checked: !state.heading, onSelect: command(c => c.setParagraph()) },
        { kind: 'sep', id: 'headings' },
        ...headings.map(level => ({
          kind: 'item' as const, id: `h${level}`, radio: true, checked: state.heading === level,
          label: <span className="fl-heading-option" style={{ '--level': level } as CSSProperties}>{msg('Heading')} {level}</span>,
          onSelect: command(c => c.setHeading(level)),
        })),
      ]
    }
    if (menu?.name === 'table') {
      return [
        { kind: 'item', id: 'rowBefore', label: msg('Insert row above'), onSelect: command(c => c.addTableRow('before')) },
        { kind: 'item', id: 'rowAfter', label: msg('Insert row below'), onSelect: command(c => c.addTableRow('after')) },
        { kind: 'item', id: 'deleteRow', label: msg('Delete row'), onSelect: command(c => c.deleteTableRow()) },
        { kind: 'sep', id: 'columns' },
        { kind: 'item', id: 'colBefore', label: msg('Insert column left'), onSelect: command(c => c.addTableColumn('before')) },
        { kind: 'item', id: 'colAfter', label: msg('Insert column right'), onSelect: command(c => c.addTableColumn('after')) },
        { kind: 'item', id: 'deleteCol', label: msg('Delete column'), onSelect: command(c => c.deleteTableColumn()) },
        { kind: 'sep', id: 'align' },
        ...(['left', 'center', 'right'] as const).map(side => ({
          kind: 'item' as const, id: side, label: { left: msg('Align column left'), center: msg('Align column center'), right: msg('Align column right') }[side], onSelect: command(c => c.setTableColumnAlignment(side)),
        })),
        { kind: 'sep', id: 'delete' },
        { kind: 'item', id: 'deleteTable', label: msg('Delete table'), icon: 'trash', danger: true, onSelect: command(c => c.deleteTable()) },
      ]
    }
    const result: MenuEntry[] = []
    for (const group of hidden) {
      if (result.length) result.push({ kind: 'sep', id: `sep-${group[0].icon}` })
      for (const tool of group) {
        result.push({
          kind: 'item', id: tool.label, icon: tool.icon, label: tool.label, checked: tool.pressed,
          disabled: tool.disabled, onSelect: tool.run!,
        })
      }
    }
    if (plugins.length && document) {
      result.push({ kind: 'label', id: 'plugins', label: msg('Plugins') })
      for (const action of plugins) {
        result.push({ kind: 'item', id: `plugin-${action.id}`, icon: action.icon ?? 'puzzle', label: action.label, onSelect: () => action.run(document) })
      }
    }
    return result
  }

  return (
    <div className="fl-editor-toolbar" ref={root} role="toolbar" aria-label={msg('Document formatting')} onKeyDown={moveFocus}
      style={{ '--gap': `${gap}px`, '--divider': `${divider}px`, '--button': `${button}px`, '--style-width': `${styleWidth}px` } as CSSProperties}>
      {visible.map((group, i) => (
        <Fragment key={group[0].label}>
          {i > 0 && <span className="fl-editor-toolbar__sep" />}
          {i === visible.length - 1 && more && (
            <button
              type="button"
              className="fl-editor-tool"
              title={msg('More formatting')}
              aria-label={msg('More formatting')}
              tabIndex={tabKey === 'more' ? 0 : -1}
              onFocus={() => setTabStop('more')}
              aria-expanded={menu?.name === 'more'}
              aria-haspopup="menu"
              onClick={e => toggle('more', e.currentTarget)}
            >
              <Icon name="more" size={18} strokeWidth={3.4} />
            </button>
          )}
          {group.map(tool => (
            <button
              key={tool.icon ?? 'style'}
              ref={tool.menu === 'table' ? tableButton : undefined}
              type="button"
              className={`fl-editor-tool${tool.wide ? ' fl-editor-tool--style' : ''}`}
              aria-label={tool.wide ? msg('Text style, {styleName}', { styleName }) : tool.label}
              title={tool.wide ? msg('Text style · {styleName}', { styleName }) : tool.shortcut ? `${tool.label} (Ctrl/Cmd+${tool.shortcut})` : tool.label}
              tabIndex={tabKey === (tool.icon ?? 'style') ? 0 : -1}
              onFocus={() => setTabStop(tool.icon ?? 'style')}
              disabled={tool.disabled}
              aria-pressed={tool.pressed}
              aria-haspopup={tool.menu ? 'menu' : undefined}
              aria-expanded={tool.menu ? menu?.name === tool.menu : undefined}
              data-active={tool.menu === 'table' || (tool.wide && state.heading) || undefined}
              onMouseDown={event => event.preventDefault()}
              onClick={event => tool.menu ? toggle(tool.menu, event.currentTarget) : tool.run?.()}
            >
              {tool.icon ? <Icon name={tool.icon} size={16} /> : <>{styleLabel}<Icon name="chevronDown" size={13} /></>}
            </button>
          ))}
        </Fragment>
      ))}
      {menu && (menu.name !== 'more' || more) && (menu.name !== 'table' || state.table) && (
        <FloatingMenu
          key={menu.name}
          anchor={{ element: menu.element, placement: menu.name === 'style' ? 'bottom-start' : 'bottom-end' }}
          entries={entries()}
          onClose={() => setMenu(null)}
        />
      )}
    </div>
  )
}
