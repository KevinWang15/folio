import type { MarkdownEditor } from 'markora'

const GLOW_MS = 2400
const stillGlows = new WeakMap<Element, ReturnType<typeof setTimeout>>()

function prefersReducedMotion(): boolean {
  return typeof window !== 'undefined' && window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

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
 * Highlights elements briefly and scrolls them into view.
 * When `overlayIn` is provided (required for ProseMirror-owned DOM), draws a ResizeObserver-tracked
 * overlay box inside `overlayIn` so ProseMirror's DOM is never mutated.
 */
export function revealChanged(elements: readonly Element[], options: { overlayIn?: HTMLElement } = {}): void {
  const shown = elements.filter(el => el.isConnected)
  if (shown.length === 0) return
  const still = prefersReducedMotion()
  const { overlayIn } = options
  if (overlayIn) {
    if (getComputedStyle(overlayIn).position === 'static') {
      overlayIn.style.position = 'relative'
    }
    const box = overlayIn.ownerDocument.createElement('div')
    box.className = 'fl-reveal-box'
    box.setAttribute('aria-hidden', 'true')
    const place = () => {
      const frame = overlayIn.getBoundingClientRect()
      const rects = shown.map(el => el.getBoundingClientRect())
      const top = Math.min(...rects.map(r => r.top))
      const bottom = Math.max(...rects.map(r => r.bottom))
      const left = Math.min(...rects.map(r => r.left))
      const right = Math.max(...rects.map(r => r.right))
      Object.assign(box.style, {
        top: `${top - frame.top + overlayIn.scrollTop}px`,
        left: `${left - frame.left + overlayIn.scrollLeft}px`,
        width: `${right - left}px`,
        height: `${bottom - top}px`,
      })
    }
    place()
    overlayIn.appendChild(box)
    const observer = new ResizeObserver(place)
    for (const el of shown) observer.observe(el)
    let cleaned = false
    const done = () => {
      if (cleaned) return
      cleaned = true
      clearTimeout(fallbackTimer)
      observer.disconnect()
      box.remove()
    }
    // Fallback timer ensures ResizeObserver & overlay never leak even if stock CSS animation is disabled.
    const fallbackTimer = setTimeout(done, GLOW_MS + 300)
    if (!still) box.addEventListener('animationend', done, { once: true })
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        place()
        scrollToShow(shown[0]!)
      }),
    )
    return
  }

  for (const element of shown) {
    element.classList.remove('fl-revealed')
    void (element as HTMLElement).offsetWidth
    element.classList.add('fl-revealed')
    if (still) {
      clearTimeout(stillGlows.get(element))
      stillGlows.set(
        element,
        setTimeout(() => {
          element.classList.remove('fl-revealed')
          stillGlows.delete(element)
        }, GLOW_MS),
      )
      continue
    }
    const end = (event: Event) => {
      if (event.target !== element || (event as AnimationEvent).animationName !== 'fl-revealed') return
      element.classList.remove('fl-revealed')
      element.removeEventListener('animationend', end)
    }
    element.addEventListener('animationend', end)
  }
  scrollToShow(shown[0]!)
}
