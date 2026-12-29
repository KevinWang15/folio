// Only this module and the TTY driver generate control sequences. Treat all
// user input, files and server text as data, including C1 controls and OSC.
export const ESC = '\x1b'
export const CSI = ESC + '['
const RESET = CSI + '0m'
export const CLEAR = CSI + '2J' + CSI + 'H'
export const ERASE = '\r' + CSI + '2K'
export const HIDE = CSI + '?25l'
export const SHOW = CSI + '?25h'
export const CRLF = '\r\n'
export const safe = value => String(value).replace(/[\x00-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g, ' ')
export const ink = (code, value) => CSI + code + 'm' + safe(value) + RESET
export const at = (row, col = 1) => CSI + row + ';' + col + 'H'

const names = [
  'black', 'red', 'green', 'yellow', 'blue', 'magenta', 'cyan', 'white',
  'brightBlack', 'brightRed', 'brightGreen', 'brightYellow', 'brightBlue',
  'brightMagenta', 'brightCyan', 'brightWhite',
]
const linux = [
  '#0c1019', '#f07178', '#67d7a3', '#efb45d', '#679cf8', '#ba97ef', '#59cfdf', '#d0d9e8',
  '#8594ae', '#ff838f', '#85ecb4', '#ffcf76', '#86b3ff', '#d5abff', '#83e3ef', '#f3f7ff',
]
const phosphor = {
  green: ['#020905', '#4f995d', '#77ed8c', '#c0ffc5'],
  amber: ['#0b0702', '#aa7934', '#ffb741', '#ffe4a2'],
  gray: ['#050506', '#91969b', '#c4c8cc', '#ffffff'],
}
/** The palettes `color` switches between: the default colors, then the single-color phosphor screens. */
export const PALETTES = ['default', ...Object.keys(phosphor)]

export function theme(palette) {
  const shades = phosphor[palette]
  const colors = shades ? [0, 2, 2, 2, 1, 2, 2, 2, 1, 3, 3, 3, 2, 3, 3, 3].map(i => shades[i]) : linux
  return {
    ...Object.fromEntries(names.map((name, i) => [name, colors[i]])),
    foreground: colors[7], background: colors[0], cursor: colors[11], cursorAccent: colors[0],
    selectionBackground: colors[6], selectionForeground: colors[0],
  }
}

// The bundled terminal uses Unicode 6 cell widths (ASCII/CP437 = 1, CJK = 2).
function width(ch) {
  if (/\p{M}/u.test(ch)) return 0
  return /[\u1100-\u115f\u2329\u232a\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe6f\uff01-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}]/u.test(ch) ? 2 : 1
}
export function cells(text) {
  let len = 0
  for (const ch of text) len += width(ch)
  return len
}
export function fit(text, max) {
  let result = ''
  for (const ch of text) {
    max -= width(ch)
    if (max < 0) break
    result += ch
  }
  return result
}

export function wrap(text, cols, limit = Infinity) {
  const lines = []
  let rest = safe(text)
  while (rest && lines.length < limit) {
    let part = fit(rest, Math.max(2, cols))
    if (part !== rest) {
      if (lines.length + 1 === limit) {
        const tail = fit(part, cols - 3)
        const cut = tail.lastIndexOf(' ')
        lines.push((cut > tail.length / 2 ? tail.slice(0, cut) : tail).trimEnd() + '...')
        break
      }
      const space = part.lastIndexOf(' ')
      if (space > part.length / 2 && rest[part.length] !== ' ') part = part.slice(0, space)
    }
    lines.push(part.trimEnd())
    rest = rest.slice(part.length).trimStart()
  }
  return lines.length ? lines : ['']
}

// Keep shell SGR colors. Other escape sequences, including OSC, DCS, cursor
// movement and clipboard operations, never pass from a file to the terminal.
export function displayText(text) {
  return String(text).replace(/\r\n/g, '\n')
    .replace(/\x1b\[[0-9;]{0,48}m|[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/g,
      token => token.length > 1 ? token : '')
    .replace(/\n/g, CRLF) + RESET
}

export function paintPrompt(label) {
  const split = label.indexOf(':')
  if (split < 0 || !label.endsWith('$ ')) return ink(94, label)
  return ink(92, label.slice(0, split)) + ink(97, ':') +
    ink(94, label.slice(split + 1, -2)) + ink(97, '$ ')
}

export function banner(state, ctx) {
  const { cols, rows, version, spaceCount } = ctx
  const user = state.user + '@folio'
  const count = spaceCount === null ? 'sign in to read' : `${spaceCount} space${spaceCount === 1 ? '' : 's'}`
  const headline = ink(92, user)
  if (cols < 60 || rows < 20) {
    return [
      ink(92, 'Folio Linux ') + ink(97, version),
      ink(96, 'just-bash') + ink(90, '  /  ') + ink(94, '/spaces') + '  ' + safe(count),
    ].join(CRLF) + CRLF
  }
  const field = (name, value) => ink(96, name.padEnd(11)) + ink(37, value)
  const art = [
    '        .--.        ',
    '       |o_o |       ',
    '       |:~: |       ',
    '      //   \\ \\      ',
    '     (|     | )     ',
    "    /'\\_   _/`\\    ",
    '    \\___)=(___/    ',
  ]
  const details = [
    headline, ink(90, '─'.repeat(Math.min(36, user.length))),
    field('OS', 'Folio Linux ' + version),
    field('Shell', 'just-bash'),
    field('Terminal', `xterm.js  ${cols}×${rows}`),
    field('Spaces', count + ' in /spaces'),
    field('Storage', 'session memory'),
  ]
  const palette = high => Array.from({ length: 8 }, (_, i) => ink((high ? 100 : 40) + i, '   ')).join('')
  const tux = art.map((line, i) => {
    const left = i === 2 ? ink(97, '       |') + ink(93, ':~:') + ink(97, ' |') :
      i === 6 ? ink(93, line.trimEnd()) : ink(97, line.trimEnd())
    return left + ' '.repeat(24 - line.trimEnd().length) + details[i]
  })
  return ['', ...tux, '', ' '.repeat(24) + palette(false), ' '.repeat(24) + palette(true)].join(CRLF) + CRLF
}

export function hint(cols, authenticated) {
  const suggestions = [['ls /spaces', 'your spaces'], ['browse', 'find a page'], ['recent', 'latest pages'],
    authenticated ? ['logout', 'sign out'] : ['login', 'sign in'], ['help', 'commands']]
  const lines = suggestions.map(([cmd, desc]) => ink(92, cmd) + ' ' + ink(90, desc))
  return lines.join(cols >= 90 ? '    ' : CRLF) + CRLF
}
