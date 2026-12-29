import { Companion } from '../Companion.jsx'

// Inkling stays out of the way on the plugins page, so a misbehaving plugin is easy to turn off.
export function overlays(input, next, ctx) {
  const items = next(input)
  return input.pathname.startsWith('/plugins') ? items : [...items, { id: 'inkling', render: () => <Companion ctx={ctx} /> }]
}
