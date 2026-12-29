import { RequireAuth } from '@folio/host'
import { Terminal } from '../Terminal.jsx'

const TERMINAL_PATH = '/terminal'

export function routes(input, next, ctx) {
  return [...next(input), { path: TERMINAL_PATH, element: <RequireAuth><Terminal ctx={ctx} /></RequireAuth> }]
}
