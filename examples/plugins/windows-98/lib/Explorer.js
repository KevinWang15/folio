import React, { useEffect, useState } from 'react'
import { paths, workspace } from '@folio/host'
import { MenuIcon } from './Taskbar.js'

const h = React.createElement

// My Spaces: Folio's spaces as folders. Double-click one, or press Enter, to open it in a window.
export function Explorer({ strings, onOpen }) {
  const [spaces, setSpaces] = useState(null)
  const [error, setError] = useState(null)
  const [selected, setSelected] = useState(null)

  useEffect(() => {
    let alive = true
    workspace.spaces().then(list => { if (alive) setSpaces(list) }, failure => { if (alive) setError(failure.message) })
    return () => { alive = false }
  }, [])

  const open = space => onOpen(paths.space(space.id))
  const count = spaces?.length ?? 0

  return h('div', { className: 'w98-explorer' },
    h('div', { className: 'w98-explorer-address' },
      h('span', null, 'Address'),
      h('span', { className: 'w98-explorer-path' }, h(MenuIcon, { name: 'folder' }), strings.spaces)),
    h('div', { className: 'w98-explorer-items', role: 'group', 'aria-label': strings.spaces },
      error ? h('p', { className: 'w98-explorer-note' }, error)
        : !spaces ? h('p', { className: 'w98-explorer-note' }, strings.loading)
          : spaces.length === 0 ? h('p', { className: 'w98-explorer-note' }, 'This folder is empty.')
            : spaces.map(space => h('button', {
              type: 'button',
              key: space.id,
              className: `w98-explorer-item${selected === space.id ? ' w98-selected' : ''}`,
              title: space.description || space.name,
              'aria-pressed': selected === space.id,
              onClick: () => setSelected(space.id),
              onDoubleClick: () => open(space),
              onKeyDown: event => { if (event.key === 'Enter') { event.preventDefault(); open(space) } },
            },
              h(MenuIcon, { name: space.kind === 'personal' ? 'home' : 'folder' }),
              h('span', null, space.name)))),
    h('footer', { className: 'w98-explorer-status' }, `${count} object${count === 1 ? '' : 's'}`))
}
