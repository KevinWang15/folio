import { useEffect, useState } from 'react'
import { notify, usePluginStorage } from '@folio/host'
import { Button, Field, Switch } from '@folio/ui'
import { DEFAULT_SETTINGS, SETTINGS_KEY } from '../settings.js'

function SettingsForm({ ctx, onClose }) {
  const [saved, save, loaded] = usePluginStorage(ctx, SETTINGS_KEY, DEFAULT_SETTINGS)
  const [draft, setDraft] = useState(null)
  useEffect(() => { if (loaded && !draft) setDraft({ ...DEFAULT_SETTINGS, ...saved }) }, [loaded, saved, draft])
  if (!draft) return null
  const change = patch => setDraft({ ...draft, ...patch })
  return (
    <form className="wt-settings" onSubmit={async event => {
      event.preventDefault()
      await save({ ...draft, dailyGoal: Math.max(0, Math.round(Number(draft.dailyGoal) || 0)) })
      notify('Writer’s Toolkit settings saved', 'success')
      onClose()
    }}>
      <Field label="Daily goal (words added to a page)">
        <input className="fl-input" type="number" min="0" step="50" value={draft.dailyGoal} onChange={e => change({ dailyGoal: e.target.value })} />
      </Field>
      <Field label="House style guide" hint="Shown to Ask AI when the switch below is on.">
        <textarea className="fl-textarea" rows={5} value={draft.styleGuide} onChange={e => change({ styleGuide: e.target.value })} />
      </Field>
      <Switch checked={draft.styleGuideForAi} onChange={checked => change({ styleGuideForAi: checked })} label="Tell Ask AI about the style guide" />
      <div className="fl-btn-row">
        <Button onClick={onClose}>Cancel</Button>
        <Button type="submit" variant="primary">Save</Button>
      </div>
    </form>
  )
}

export function settings(props, _next, ctx) {
  return <SettingsForm ctx={ctx} onClose={props.onClose} />
}
