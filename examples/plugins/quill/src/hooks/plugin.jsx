import { usePluginStorage } from '@folio/host'
import { Button, Field, Switch } from '@folio/ui'
import { PLUMAGES, PREFS_KEY, withDefaults } from '../prefs.js'

function Settings({ ctx, onClose }) {
  const [stored, save, loaded] = usePluginStorage(ctx, PREFS_KEY, null)
  if (!loaded) return null
  const prefs = withDefaults(stored)
  const set = patch => save({ ...prefs, ...patch })
  return (
    <div className="quill-settings">
      <Field label="Name">
        <input className="fl-input" maxLength={24} value={prefs.name} onChange={e => set({ name: e.target.value.trimStart() || 'Quill' })} />
      </Field>
      <Field label="Plumage">
        <div className="quill-settings__plumage" role="radiogroup" aria-label="Plumage">
          {Object.entries(PLUMAGES).map(([id, colors]) => (
            <button key={id} type="button" role="radio" aria-checked={prefs.plumage === id} title={colors.label}
              style={{ '--swatch': colors.body, '--swatch-2': colors.belly }} onClick={() => set({ plumage: id })}>
              <span className="fl-sr-only">{colors.label}</span>
            </button>
          ))}
        </div>
      </Field>
      {[
        ['chatty', 'Remarks', 'Now and then, a short remark about the page you are reading. Each one uses your AI connection.'],
        ['readPage', 'Read the open page', 'Remarks and the This page tab send the open page to your AI connection.'],
        ['web', 'Web search', "Use your AI gateway's web search tool. Only your search words go to it."],
      ].map(([key, title, detail]) => (
        <div key={key} className="quill-setting">
          <div><strong>{title}</strong><span>{detail}</span></div>
          <Switch checked={prefs[key]} onChange={on => set({ [key]: on })} label={title} />
        </div>
      ))}
      <div className="fl-btn-row"><Button variant="primary" onClick={onClose}>Done</Button></div>
    </div>
  )
}

export function settings(props, _next, ctx) {
  return <Settings ctx={ctx} onClose={props.onClose} />
}
