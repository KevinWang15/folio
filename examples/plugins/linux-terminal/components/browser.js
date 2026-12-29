import { at, cells, CLEAR, CSI, ESC, fit, HIDE, ink, safe, SHOW, wrap } from './ansi.js'

// A full-screen terminal program for picking one of `items` ({ name, label, detail, search }). It only knows
// the byte stream and terminal size. ESC or :q restores the original screen and scrollback.
export function browser(term, items, initial, scope, done) {
  let query = initial, index = 0, offset = 0, pageSize = 1, matches = []
  const lines = items.map(item => ({ item, name: item.name, label: safe(item.label), search: item.search }))
  function draw() {
    const { cols, rows } = term
    const needle = query.trim().toLowerCase()
    matches = lines.filter(line => line.search.includes(needle))
    const count = matches.length
    const compact = cols < 68
    const detailRows = rows < 13 ? 0 : rows < 20 ? 2 : rows >= 33 ? 5 : 3
    const divider = rows - detailRows - 2
    pageSize = Math.max(1, detailRows ? divider - 4 : rows - 4)
    index = Math.max(0, Math.min(index, count - 1))
    offset = Math.max(0, Math.min(Math.max(offset, index - pageSize + 1), index, count - pageSize))
    const selected = matches[index]
    let output = HIDE + CLEAR
    const put = (row, str, color = 37) => {
      if (row <= 0 || row > rows) return
      output += at(row) + ink(color, fit(safe(str), cols))
    }
    const status = `${count ? index + 1 : 0}/${count}`
    put(1, 'browse  ' + safe(scope), 96)
    if (cols > 32) output += at(1, cols - status.length) + ink(93, status)
    const filter = 'filter> ' + [...fit([...query].reverse().join(''), cols - 9)].reverse().join('')
    put(2, filter, 97)
    put(3, '─'.repeat(cols), 36)
    if (!selected) put(4, '  No matches. Backspace to edit.', 93)
    for (let i = offset; i < Math.min(count, offset + pageSize); i++) {
      const { name, label } = matches[i]
      const active = i === index
      const line = (active ? '› ' : '  ') + (compact ? name : fit(name, 30).padEnd(32) + label)
      const fitted = fit(line, cols)
      put(i - offset + 4, active ? fitted + ' '.repeat(cols - cells(fitted)) : fitted, active ? '30;106' : 37)
    }
    if (detailRows) {
      put(divider, '─'.repeat(cols), 36)
      if (selected) {
        put(divider + 1, selected.label, 93)
        wrap(selected.item.detail, cols, detailRows).forEach((line, i) => put(divider + 2 + i, line))
      }
    }
    put(rows, compact ? '↑↓ Move  Enter Open  Esc/:q Back' : '↑↓ Move   PgUp/PgDn Page   Type to filter   Enter Open   Esc/:q Back', 96)
    term.write(output + at(2, cells(filter) + 1) + SHOW)
  }
  function key(data) {
    switch (data) {
      case ESC: return done(null)
      case '\r':
        if (query.toLowerCase().endsWith(':q')) return done(null)
        if (matches[index]) return done(matches[index].item)
        break
      case CSI + 'A': index--; break
      case CSI + 'B': index++; break
      case CSI + '5~': index -= pageSize; break
      case CSI + '6~': index += pageSize; break
      case CSI + 'H': index = 0; break
      case CSI + 'F': index = matches.length - 1; break
      case '\x7f': case '\b': query = [...query].slice(0, -1).join(''); index = 0; break
      case '\x15': query = ''; index = 0; break
      default:
        if (/^[^\x00-\x1f\x7f]+$/.test(data)) {
          query = (query + data).slice(0, 80)
          index = 0
        }
    }
    draw()
  }
  term.write(CSI + '?1049h')
  draw()
  return { key, resize: draw, close: () => term.write(HIDE + CSI + '?1049l') }
}
