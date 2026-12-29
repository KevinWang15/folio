import React from 'react'
import { Terminal } from '../components/Terminal.js'

// The terminal takes the whole window in place of Folio's frame. Folio keeps the frame mounted from page to
// page, so the session survives moving around.
export function layout(props, next, ctx) {
  return React.createElement(Terminal, { ctx })
}

// Nothing floats over the terminal: overlays from other plugins would cover its text.
export function overlays() {
  return []
}
