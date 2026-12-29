import { at, cells, CLEAR, CSI, ESC, fit, HIDE, ink, safe, SHOW } from './ansi.js'

// Keep source offsets across soft wraps. Search uses the original lines so a
// match can straddle a screen edge, and resize can recover the reading position.
export function less(term, lines, label, done, { nested = false } = {}) {
  const source = lines.map(safe)
  const text = source.join('\n')
  let rows = [], height = 1, top = 0
  let editing = false, query = '', pattern = '', matches = [], selected = -1

  function layout() {
    const anchor = rows[top]?.start ?? 0
    const cols = Math.max(2, term.cols)
    height = Math.max(1, term.rows - 1)
    rows = []
    let offset = 0
    for (const line of source) {
      let index = 0
      do {
        const part = fit(line.slice(index), cols)
        rows.push({ start: offset + index, part })
        index += part.length
      } while (index < line.length)
      offset += line.length + 1
    }
    top = Math.max(0, rows.findLastIndex(row => row.start <= anchor))
    draw()
  }

  function find(direction) {
    if (!matches.length) return
    selected = (selected + direction + matches.length) % matches.length
    const hit = matches[selected]
    const index = rows.findLastIndex(row => row.start <= hit)
    if (index < top || index >= top + height) top = Math.floor(index / height) * height
  }

  function search() {
    editing = false
    if (!query) return find(1)
    pattern = query
    // Treat user input as literal text, even if it contains regex operators.
    const literal = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
    matches = Array.from(text.matchAll(new RegExp(literal, 'giu')), hit => hit.index)
    selected = matches.findIndex(pos => pos >= (rows[top]?.start ?? 0))
    if (selected < 0) selected = 0
    find(0)
  }

  function paint({ part, start }) {
    const hit = matches[selected]
    if (hit === undefined || hit >= start + part.length || hit + pattern.length <= start) return part
    const from = Math.max(0, hit - start), to = hit + pattern.length - start
    return part.slice(0, from) + ink('30;103', part.slice(from, to)) + part.slice(to)
  }

  function footer(cols) {
    const page = 1 + Math.floor(top / height)
    const total = Math.max(1, Math.ceil(rows.length / height))
    const end = top + height >= rows.length ? ' (END)' : ''
    const progress = (top % height
      ? `${top + 1}-${Math.min(top + height, rows.length)}/${rows.length}`
      : `${cols >= 58 ? 'Page ' : ''}${page}/${total}`) + end
    const result = pattern ? (matches.length ? `${selected + 1}/${matches.length} matches` : 'Not found') : ''
    const name = result || safe(label)
    const tips = cols >= 68 ? 'Space/B page   / find   q quit' : 'q quit'
    const detail = fit(name, cols - cells(progress + tips) - 12)
    const parts = ['less', detail, progress, tips]
    return ink('30;106', fit(' ' + parts.filter(Boolean).join('  ') + ' ', cols))
  }

  function draw() {
    const { cols } = term
    let out = HIDE + CLEAR
    for (let i = 0; i < height; i++) {
      const row = rows[top + i]
      out += at(i + 1) + (row ? paint(row) : ink(90, '~'))
    }
    out += at(term.rows)
    if (editing) {
      const tail = [...fit([...query].reverse().join(''), cols - 2)].reverse().join('')
      out += ink(93, '/') + ink(97, tail) + SHOW
    } else out += footer(cols)
    term.write(out)
  }

  function key(data, pasted) {
    if (editing) {
      if (data === ESC) editing = false
      else if (data === '\r' || data === '\n') search()
      else if (data === '\b' || data === '\x7f') query = [...query].slice(0, -1).join('')
      else if (data === '\x15') query = ''
      else if (!data.startsWith(ESC)) query = (query + safe(data)).slice(0, 160)
      return draw()
    }
    if (pasted) return
    switch (data) {
      case 'q': case 'Q': case ESC: return done()
      case ' ': case 'f': case CSI + '6~':
        if (top + height < rows.length) top += height
        break
      case 'B': case 'b': case CSI + '5~': top = Math.max(0, top - height); break
      case 'j': case '\r': case '\n': case CSI + 'B':
        if (top + height < rows.length) top++
        break
      case 'k': case CSI + 'A': top = Math.max(0, top - 1); break
      case 'g': case CSI + 'H': top = 0; break
      case 'G': case CSI + 'F': top = Math.max(0, Math.ceil(rows.length / height) - 1) * height; break
      case '/': editing = true; query = ''; break
      case 'n': find(1); break
      case 'N': find(-1); break
      default: return
    }
    draw()
  }

  if (!nested) term.write(CSI + '?1049h')
  layout()
  return { key, resize: layout, close: () => { if (!nested) term.write(HIDE + CSI + '?1049l') } }
}
