import type { MarkdownEditor } from 'markora'
import { prefersReducedMotion } from './utils.ts'

const GLOW_MS = 2400

function scrollToShow(element: Element) {
  const height = element.getBoundingClientRect().height
  element.scrollIntoView({
    block: height < window.innerHeight * 0.7 ? 'center' : 'start',
    behavior: prefersReducedMotion() ? 'auto' : 'smooth',
  })
}

/**
 * Computes the top-level ProseMirror DOM blocks whose Markdown changed compared to `before`
 * using Markora's exact source map.
 */
export function changedBlocks(editor: MarkdownEditor, before: string): Element[] {
  const map = editor.getMarkdownWithSourceMap()
  const after = map.markdown
  if (after === before) return []
  let start = 0
  while (start < before.length && start < after.length && before[start] === after[start]) start++
  let end = 0
  while (
    end < before.length - start
    && end < after.length - start
    && before[before.length - 1 - end] === after[after.length - 1 - end]
  ) {
    end++
  }
  while (start < after.length - end && after[start] === '\n') start++
  const from = map.markdownOffsetToPos(Math.min(start, after.length))
  const to = Math.max(from, map.markdownOffsetToPos(Math.max(start, after.length - end)))
  const blocks: Element[] = []
  editor.view.state.doc.forEach((node, offset) => {
    if (offset + node.nodeSize <= from || offset > to) return
    const element = editor.view.nodeDOM(offset)
    if (element instanceof Element) blocks.push(element)
  })
  return blocks
}

/**
 * Highlights elements briefly and scrolls them into view. The highlight is a box drawn inside `frame`,
 * which follows the elements as they resize, so the editor's own DOM is never changed.
 */
export function revealChanged(elements: readonly Element[], frame: HTMLElement): void {
  const shown = elements.filter(el => el.isConnected)
  if (shown.length === 0) return
  if (getComputedStyle(frame).position === 'static') {
    frame.style.position = 'relative'
  }
  const box = frame.ownerDocument.createElement('div')
  box.className = 'fl-reveal-box'
  box.setAttribute('aria-hidden', 'true')
  const place = () => {
    const bounds = frame.getBoundingClientRect()
    const rects = shown.map(el => el.getBoundingClientRect())
    const top = Math.min(...rects.map(r => r.top))
    const bottom = Math.max(...rects.map(r => r.bottom))
    const left = Math.min(...rects.map(r => r.left))
    const right = Math.max(...rects.map(r => r.right))
    Object.assign(box.style, {
      top: `${top - bounds.top + frame.scrollTop}px`,
      left: `${left - bounds.left + frame.scrollLeft}px`,
      width: `${right - left}px`,
      height: `${bottom - top}px`,
    })
  }
  place()
  frame.appendChild(box)
  const observer = new ResizeObserver(place)
  for (const el of shown) observer.observe(el)
  let cleaned = false
  const done = () => {
    if (cleaned) return
    cleaned = true
    clearTimeout(timer)
    observer.disconnect()
    box.remove()
  }
  // The timer also ends the highlight when no animation does: with reduced motion, or without stock CSS.
  const timer = setTimeout(done, GLOW_MS + 300)
  if (!prefersReducedMotion()) box.addEventListener('animationend', done, { once: true })
  requestAnimationFrame(() =>
    requestAnimationFrame(() => {
      place()
      scrollToShow(shown[0]!)
    }),
  )
}
