import { Companion } from '../Companion.jsx'

// Quill sits over every page, except the Plugins page, so a plugin that misbehaves is easy to turn off there.
export function overlays(input, next, ctx) {
  const items = next(input)
  return input.pathname.startsWith('/plugins') ? items : [...items, { id: 'quill', render: () => <Companion ctx={ctx} /> }]
}
