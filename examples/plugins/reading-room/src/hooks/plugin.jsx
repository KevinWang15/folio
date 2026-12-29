import { usePluginStorage } from '@folio/host'
import { Button, Switch } from '@folio/ui'
import { DEFAULT_PREFS, PREFS_KEY, SHORTCUTS_KEY } from '../prefs.js'

function Settings({ ctx, onClose }) {
  const [prefs, setPrefs] = usePluginStorage(ctx, PREFS_KEY, DEFAULT_PREFS)
  const [shortcuts, setShortcuts] = usePluginStorage(ctx, SHORTCUTS_KEY, [])
  const show = { ...DEFAULT_PREFS, ...prefs }
  const toggle = key => checked => setPrefs({ ...show, [key]: checked })
  return (
    <div className="rr-settings">
      <p className="fl-muted fl-small">Choose what the start page shows. Changes apply at once.</p>
      <Switch checked={show.shortcuts} onChange={toggle('shortcuts')} label="Shortcuts" />
      <Switch checked={show.recent} onChange={toggle('recent')} label="Continue reading" />
      <Switch checked={show.spaces} onChange={toggle('spaces')} label="Spaces" />
      <div className="fl-btn-row">
        <Button variant="danger" disabled={shortcuts.length === 0} onClick={() => setShortcuts([])}>Clear {shortcuts.length} shortcuts</Button>
        <Button variant="primary" onClick={onClose}>Done</Button>
      </div>
    </div>
  )
}

export function settings(props, _next, ctx) {
  return <Settings ctx={ctx} onClose={props.onClose} />
}
