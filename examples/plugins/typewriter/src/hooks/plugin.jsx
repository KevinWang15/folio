import { usePluginStorage } from '@folio/host'
import { Button, Switch } from '@folio/ui'
import { FOCUS_KEY, SOUNDS_KEY } from '../prefs.js'

function Settings({ ctx, onClose }) {
  const [sounds, setSounds] = usePluginStorage(ctx, SOUNDS_KEY, false)
  const [focus, setFocus] = usePluginStorage(ctx, FOCUS_KEY, false)
  return (
    <div className="tw-settings">
      <Switch checked={sounds} onChange={setSounds} label="Key sounds while typing in a page" />
      <Switch checked={focus} onChange={setFocus} label="Focus mode (also in the topbar)" />
      <p className="fl-muted fl-small">The fonts change at the next page load, because Folio picks its fonts as it starts.</p>
      <div className="fl-btn-row"><Button variant="primary" onClick={onClose}>Done</Button></div>
    </div>
  )
}

export function settings(props, _next, ctx) {
  return <Settings ctx={ctx} onClose={props.onClose} />
}
