import { usePluginStorage } from '@folio/host'
import { Button, Field, Segmented, Switch } from '@folio/ui'
import { COLOURS, DEFAULT_PREFS, PREFS_KEY } from '../prefs.js'

function Settings({ ctx, onClose }) {
  const [stored, save] = usePluginStorage(ctx, PREFS_KEY, DEFAULT_PREFS)
  const prefs = { ...DEFAULT_PREFS, ...stored }
  const set = patch => save({ ...prefs, ...patch })
  return (
    <div className="ink-settings">
      <Field label="Colour">
        <div className="ink-settings__colours" role="radiogroup" aria-label="Colour">
          {Object.entries(COLOURS).map(([name, colour]) => (
            <button key={name} type="button" role="radio" aria-checked={prefs.colour === name} aria-label={name}
              style={{ '--ink': colour }} onClick={() => set({ colour: name })} />
          ))}
        </div>
      </Field>
      <Field label="Corner">
        <Segmented ariaLabel="Corner" value={prefs.side} onChange={side => set({ side })} options={[{ value: 'left', label: 'Bottom left' }, { value: 'right', label: 'Bottom right' }]} />
      </Field>
      <Switch checked={prefs.breaks} onChange={breaks => set({ breaks })} label="Suggest a break after 25 minutes of writing" />
      <Switch checked={prefs.notices} onChange={notices => set({ notices })} label="Show Folio’s notifications in the bubble" />
      <Switch checked={prefs.ai} onChange={ai => set({ ai })} label="Offer to summarise pages with my AI model" />
      <div className="fl-btn-row"><Button variant="primary" onClick={onClose}>Done</Button></div>
    </div>
  )
}

export function settings(props, _next, ctx) {
  return <Settings ctx={ctx} onClose={props.onClose} />
}
