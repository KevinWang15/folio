import { msg } from '../i18n/messages.ts'
import type { EditorUiFactory, MarkdownEditor } from 'markora'

type EditorView = MarkdownEditor['view']

const COMMON_LANGUAGES = [
  'typescript',
  'javascript',
  'tsx',
  'python',
  'sql',
  'bash',
  'json',
  'yaml',
  'markdown',
  'html',
  'css',
  'go',
  'rust',
  'java',
  'diff',
  'plaintext',
]

function positionNear(popover: HTMLElement, anchor: HTMLElement, preferAbove = false) {
  const rect = anchor.getBoundingClientRect()
  const vw = window.innerWidth
  const vh = window.innerHeight
  popover.style.visibility = 'hidden'
  popover.style.display = 'flex'
  const pw = popover.offsetWidth || 280
  const ph = popover.offsetHeight || 44

  let left = Math.max(8, Math.min(rect.left, vw - pw - 8))
  let top = preferAbove ? rect.top - ph - 6 : rect.bottom + 6
  if (top + ph > vh - 8) top = Math.max(8, rect.top - ph - 6)
  if (top < 8) top = Math.min(vh - ph - 8, rect.bottom + 6)
  left = Math.max(8, Math.min(left, vw - pw - 8))

  popover.style.left = `${Math.round(left)}px`
  popover.style.top = `${Math.round(top)}px`
  popover.style.visibility = 'visible'
}

/**
 * Lightweight, Folio-native Markora UI controllers for links, images, fenced code block
 * languages, and floating table editing — replacing blocking `window.prompt()` calls and
 * Markora's default no-op overlays with accessible floating popovers styled via `--fl-*` tokens.
 */
export function createFolioMarkoraUi(tableControls?: 'inline' | (() => boolean)): {
  ui: EditorUiFactory
  openLinkAtSelection: (view: EditorView) => void
} {
  let activeOpenLink: ((view: EditorView) => void) | null = null

  const ui: EditorUiFactory = options => {
    const doc = options.hostElement.ownerDocument
    const root = doc.body
    let selectionAnchor: HTMLElement | null = null

    const clearSelectionAnchor = () => {
      selectionAnchor?.remove()
      selectionAnchor = null
    }

    const createSelectionAnchor = (view: EditorView) => {
      clearSelectionAnchor()
      const coords = view.coordsAtPos(view.state.selection.from)
      const el = doc.createElement('span')
      el.setAttribute('aria-hidden', 'true')
      el.style.cssText = `position:fixed;left:${coords.left}px;top:${coords.top}px;width:1px;height:${Math.max(16, coords.bottom - coords.top)}px;pointer-events:none;`
      root.append(el)
      selectionAnchor = el
      return el
    }

    // --- 1. Link editor popover ---
    let linkBox: HTMLDivElement | null = null
    let linkView: EditorView | null = null
    let linkOutsideHandler: ((e: PointerEvent) => void) | null = null

    const closeLink = (refocusEditor: boolean) => {
      if (linkOutsideHandler) {
        doc.removeEventListener('pointerdown', linkOutsideHandler, true)
        linkOutsideHandler = null
      }
      linkBox?.remove()
      linkBox = null
      const v = linkView
      linkView = null
      clearSelectionAnchor()
      if (refocusEditor && v) v.focus()
    }

    const linkEditor = {
      open(view: EditorView, marker: HTMLElement, href: string) {
        closeImage(false)
        closeLang(false)
        closeLink(false)
        linkView = view

        const box = doc.createElement('div')
        box.className = 'fl-md-popover'
        box.setAttribute('role', 'dialog')
        box.setAttribute('aria-label', msg('Edit link'))

        const input = doc.createElement('input')
        input.type = 'url'
        input.className = 'fl-input fl-input--sm'
        input.placeholder = 'https://… or /docs/…'
        input.value = href
        input.style.minWidth = '230px'

        const saveBtn = doc.createElement('button')
        saveBtn.type = 'button'
        saveBtn.className = 'fl-btn fl-btn--sm fl-btn--primary'
        saveBtn.textContent = msg('Apply')

        const removeBtn = doc.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'fl-btn fl-btn--sm fl-btn--ghost'
        removeBtn.textContent = msg('Unlink')

        const apply = () => {
          const next = input.value.trim()
          if (next) options.updateLinkHref(view, next)
          else options.removeActiveLink(view)
          closeLink(true)
        }

        saveBtn.addEventListener('click', apply)
        removeBtn.addEventListener('click', () => {
          options.removeActiveLink(view)
          closeLink(true)
        })
        input.addEventListener('keydown', e => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            apply()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            closeLink(true)
          }
        })

        box.append(input, saveBtn)
        if (href) {
          const openLink = doc.createElement('a')
          openLink.className = 'fl-btn fl-btn--sm fl-btn--ghost'
          openLink.textContent = msg('Open')
          openLink.target = '_blank'
          openLink.rel = 'noopener noreferrer'
          openLink.href = href
          box.append(openLink, removeBtn)
        }
        root.append(box)
        linkBox = box
        positionNear(box, marker)
        input.focus()
        input.select()

        linkOutsideHandler = (e: PointerEvent) => {
          if (!box.contains(e.target as Node)) closeLink(false)
        }
        doc.addEventListener('pointerdown', linkOutsideHandler, true)
      },
      close: closeLink,
      destroy: () => closeLink(false),
    }

    // --- 2. Image editor popover ---
    let imageBox: HTMLDivElement | null = null
    let imageView: EditorView | null = null
    let imageOutsideHandler: ((e: PointerEvent) => void) | null = null

    const closeImage = (refocusEditor: boolean) => {
      if (imageOutsideHandler) {
        doc.removeEventListener('pointerdown', imageOutsideHandler, true)
        imageOutsideHandler = null
      }
      imageBox?.remove()
      imageBox = null
      const v = imageView
      imageView = null
      if (refocusEditor && v) v.focus()
    }

    const imageEditor = {
      open(view: EditorView, marker: HTMLElement, info: { pos: number; node: { attrs: Record<string, unknown> } }) {
        closeLink(false)
        closeLang(false)
        closeImage(false)
        imageView = view

        const box = doc.createElement('div')
        box.className = 'fl-md-popover fl-md-popover--col'
        box.setAttribute('role', 'dialog')
        box.setAttribute('aria-label', msg('Edit image'))

        const srcInput = doc.createElement('input')
        srcInput.className = 'fl-input fl-input--sm'
        srcInput.placeholder = msg('Image URL')
        srcInput.value = String(info.node.attrs.src ?? '')

        const altInput = doc.createElement('input')
        altInput.className = 'fl-input fl-input--sm'
        altInput.placeholder = msg('Alt text (accessibility description)')
        altInput.value = String(info.node.attrs.alt ?? '')

        const actions = doc.createElement('div')
        actions.style.cssText = 'display:flex;gap:6px;justify-content:flex-end;'

        const removeBtn = doc.createElement('button')
        removeBtn.type = 'button'
        removeBtn.className = 'fl-btn fl-btn--sm fl-btn--danger'
        removeBtn.textContent = msg('Remove')

        const saveBtn = doc.createElement('button')
        saveBtn.type = 'button'
        saveBtn.className = 'fl-btn fl-btn--sm fl-btn--primary'
        saveBtn.textContent = msg('Save')

        const apply = () => {
          const src = srcInput.value.trim()
          if (src) {
            options.updateActiveImage(view, {
              src,
              alt: altInput.value.trim() || null,
              title: (info.node.attrs.title as string | null) ?? null,
            })
          }
          closeImage(true)
        }

        saveBtn.addEventListener('click', apply)
        removeBtn.addEventListener('click', () => {
          options.removeActiveImage(view)
          closeImage(true)
        })
        const onKey = (e: KeyboardEvent) => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            apply()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            closeImage(true)
          }
        }
        srcInput.addEventListener('keydown', onKey)
        altInput.addEventListener('keydown', onKey)

        actions.append(removeBtn, saveBtn)
        box.append(srcInput, altInput, actions)
        root.append(box)
        imageBox = box
        positionNear(box, marker)
        altInput.focus()

        imageOutsideHandler = (e: PointerEvent) => {
          if (!box.contains(e.target as Node)) closeImage(false)
        }
        doc.addEventListener('pointerdown', imageOutsideHandler, true)
      },
      close: closeImage,
      destroy: () => closeImage(false),
    }

    // --- 3. Code block language popover ---
    let langBox: HTMLDivElement | null = null
    let langTrigger: HTMLElement | null = null
    let langComposing = false
    let langCancel: (() => void) | null = null
    let langOutsideHandler: ((e: PointerEvent) => void) | null = null

    const closeLang = (refocusTrigger: boolean) => {
      if (langOutsideHandler) {
        doc.removeEventListener('pointerdown', langOutsideHandler, true)
        langOutsideHandler = null
      }
      langCancel?.()
      langCancel = null
      langBox?.remove()
      langBox = null
      const trig = langTrigger
      langTrigger = null
      langComposing = false
      if (refocusTrigger && trig) trig.focus()
    }

    const codeBlockLanguageEditor = {
      open(_view: EditorView, marker: HTMLElement, request: { language: string; cancel: () => void; update: (next: string) => boolean }) {
        closeLink(false)
        closeImage(false)
        closeLang(false)
        langTrigger = marker
        langCancel = request.cancel

        const listId = `fl-lang-list-${Math.random().toString(36).slice(2, 8)}`
        const box = doc.createElement('div')
        box.className = 'fl-md-popover'
        box.setAttribute('role', 'dialog')
        box.setAttribute('aria-label', msg('Code block language'))

        const datalist = doc.createElement('datalist')
        datalist.id = listId
        for (const lang of COMMON_LANGUAGES) {
          const opt = doc.createElement('option')
          opt.value = lang
          datalist.append(opt)
        }

        const input = doc.createElement('input')
        input.className = 'fl-input fl-input--sm'
        input.setAttribute('list', listId)
        input.placeholder = msg('Language (e.g. typescript)')
        input.value = request.language
        input.style.width = '170px'
        input.addEventListener('compositionstart', () => { langComposing = true })
        input.addEventListener('compositionend', () => { langComposing = false })

        const apply = () => {
          langCancel = null
          request.update(input.value.trim())
          closeLang(true)
        }

        const saveBtn = doc.createElement('button')
        saveBtn.type = 'button'
        saveBtn.className = 'fl-btn fl-btn--sm fl-btn--primary'
        saveBtn.textContent = msg('Set')
        saveBtn.addEventListener('click', apply)

        input.addEventListener('keydown', e => {
          if (e.key === 'Enter' && !e.isComposing) {
            e.preventDefault()
            apply()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            closeLang(true)
          }
        })

        box.append(datalist, input, saveBtn)
        root.append(box)
        langBox = box
        positionNear(box, marker)
        input.focus()
        input.select()

        langOutsideHandler = (e: PointerEvent) => {
          if (!box.contains(e.target as Node)) closeLang(false)
        }
        doc.addEventListener('pointerdown', langOutsideHandler, true)
        return true
      },
      close: closeLang,
      isComposing: () => langComposing,
      destroy: () => closeLang(false),
    }

    // Compact composers keep table controls next to their own table. They scroll
    // and hide with the editor, including when switching to Markdown source.
    const inlineTables = tableControls === 'inline'
    const focusTableButton = typeof tableControls === 'function' ? tableControls : undefined
    let tableBar: HTMLDivElement | null = null

    const destroyTableBar = () => {
      tableBar?.remove()
      tableBar = null
    }

    const tableToolbar = {
      update(view: EditorView) {
        if (focusTableButton) return
        if (!view.editable) {
          destroyTableBar()
          return
        }
        const ctx = options.getTableContext(view.state)
        if (!ctx) {
          destroyTableBar()
          return
        }
        const tableDom = view.nodeDOM(ctx.tablePos)
        if (!(tableDom instanceof HTMLElement)) {
          destroyTableBar()
          return
        }

        if (!tableBar) {
          const bar = doc.createElement('div')
          bar.className = inlineTables ? 'fl-md-table-bar fl-md-table-bar--inline' : 'fl-md-popover fl-md-table-bar'
          bar.setAttribute('role', 'toolbar')
          bar.setAttribute('aria-label', msg('Table actions'))
          bar.addEventListener('mousedown', e => e.preventDefault())

          const addBtn = (label: string, title: string, onClick: () => void, danger = false) => {
            const b = doc.createElement('button')
            b.type = 'button'
            b.className = `fl-editor-toolbar__btn${danger ? ' is-danger' : ''}`
            b.textContent = label
            b.title = title
            b.addEventListener('click', () => {
              onClick()
              view.focus()
            })
            bar.append(b)
            return b
          }

          addBtn(msg('+Row ↑'), msg('Insert row above'), () => options.addTableRow(view, 'before'))
          addBtn(msg('+Row ↓'), msg('Insert row below'), () => options.addTableRow(view, 'after'))
          addBtn(msg('−Row'), msg('Delete row'), () => options.removeTableRow(view))
          addBtn(msg('+Col ←'), msg('Insert column left'), () => options.addTableColumn(view, 'before'))
          addBtn(msg('+Col →'), msg('Insert column right'), () => options.addTableColumn(view, 'after'))
          addBtn(msg('−Col'), msg('Delete column'), () => options.removeTableColumn(view))
          addBtn(msg('Left'), msg('Align column left'), () => options.setTableColumnAlignment(view, 'left'))
          addBtn(msg('Center'), msg('Align column center'), () => options.setTableColumnAlignment(view, 'center'))
          addBtn(msg('Right'), msg('Align column right'), () => options.setTableColumnAlignment(view, 'right'))
          addBtn(msg('Del Table'), msg('Delete table'), () => options.removeActiveTable(view), true)

          const container = inlineTables ? options.hostElement : root
          container.append(bar)
          tableBar = bar
        }

        if (!inlineTables) positionNear(tableBar, tableDom, true)
      },
      focus() {
        if (focusTableButton) return focusTableButton()
        const first = tableBar?.querySelector<HTMLButtonElement>('button')
        if (!first) return false
        first.focus()
        return true
      },
      destroy: destroyTableBar,
    }

    activeOpenLink = (view: EditorView) => {
      const anchor = createSelectionAnchor(view)
      if (!anchor) return
      linkEditor.open(view, anchor, '')
    }

    return {
      enabled: true,
      clearSelectionAnchor,
      createSelectionAnchor,
      linkEditor,
      imageEditor,
      codeBlockLanguageEditor,
      tableToolbar,
    }
  }

  return {
    ui,
    openLinkAtSelection(view: EditorView) {
      activeOpenLink?.(view)
    },
  }
}
