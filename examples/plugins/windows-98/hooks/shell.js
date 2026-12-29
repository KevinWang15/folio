import React from 'react'
import { Desktop } from '../components/Desktop.js'

const h = React.createElement

// The desktop replaces Folio's frame. Folio keeps the frame mounted from page to page, so the windows stay
// open as you move around; each window shows its own page.
export function layout(props) {
  return h(Desktop, { shell: props })
}
