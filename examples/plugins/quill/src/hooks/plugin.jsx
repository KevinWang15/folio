import { useId } from 'react'
import { usePluginStorage } from '@folio/host'
import { Button, Field, Switch, TextInput } from '@folio/ui'
import { DEFAULT_PREFS, PLUMAGES, PREFS_KEY, withDefaults } from '../prefs.js'
import { useStrings } from '../strings.js'

function Settings({ ctx, onClose }) {
  const { t } = useStrings()
  const plumageLabel = useId()
  const [stored, save, loaded] = usePluginStorage(ctx, PREFS_KEY, null)
  if (!loaded) return null
  const prefs = withDefaults(stored)
  const set = patch => save({ ...prefs, ...patch })
  return (
    <div className="quill-settings">
      <Field label={t.name}>
        <TextInput maxLength={24} value={prefs.name} onChange={e => set({ name: e.target.value.trimStart() || DEFAULT_PREFS.name })} />
      </Field>
      {/* A Field labels a TextInput, Select or TextArea. The swatches are buttons, so they have a label of their own. */}
      <div className="quill-settings__group">
        <span id={plumageLabel} className="quill-settings__label">{t.plumage}</span>
        <div className="quill-settings__plumage" role="radiogroup" aria-labelledby={plumageLabel}>
          {Object.entries(PLUMAGES).map(([id, colors]) => (
            <button key={id} type="button" role="radio" aria-checked={prefs.plumage === id} aria-label={t.plumages[id]} title={t.plumages[id]}
              style={{ '--swatch': colors.body, '--swatch-2': colors.belly }} onClick={() => set({ plumage: id })} />
          ))}
        </div>
      </div>
      {[
        ['chatty', t.chatty, t.chattyDetail],
        ['readPage', t.readPage, t.readPageDetail],
        ['web', t.webSearch, t.webSearchDetail],
      ].map(([key, title, detail]) => (
        <div key={key} className="quill-setting">
          <div><strong>{title}</strong><span>{detail}</span></div>
          <Switch checked={prefs[key]} onChange={on => set({ [key]: on })} label={title} />
        </div>
      ))}
      <div className="quill-settings__actions"><Button variant="primary" onClick={onClose}>{t.done}</Button></div>
    </div>
  )
}

export function settings(props, _next, ctx) {
  return <Settings ctx={ctx} onClose={props.onClose} />
}
