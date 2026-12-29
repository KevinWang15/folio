import { usePluginStorage } from '@folio/host'
import { IconButton } from '@folio/ui'
import { FOCUS_KEY } from '../prefs.js'

function FocusButton({ ctx }) {
  const [focus, setFocus] = usePluginStorage(ctx, FOCUS_KEY, false)
  return (
    <IconButton size="sm" variant={focus ? 'primary' : 'ghost'} icon={focus ? 'collapse' : 'expand'}
      label={focus ? 'Leave focus mode' : 'Focus mode'} aria-pressed={focus} onClick={() => setFocus(!focus)} />
  )
}

// In focus mode, render only the topbar and the page, centred. Otherwise hand over to the next layout,
// which keeps other plugins' layouts and Folio's own working.
function FocusLayout({ ctx, props, next }) {
  const [focus] = usePluginStorage(ctx, FOCUS_KEY, false)
  if (!focus) return next(props)
  return (
    <div className="tw-focus">
      {props.main}
      {props.dialogs}
    </div>
  )
}

export function layout(props, next, ctx) {
  return <FocusLayout ctx={ctx} props={props} next={next} />
}

export function topbarActions(input, next, ctx) {
  return [...next(input), { id: 'typewriter-focus', render: () => <FocusButton ctx={ctx} /> }]
}
