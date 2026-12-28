import { msg } from '../i18n/messages.ts'
import { useState } from 'react'
import { notify } from '../lib/notify.ts'
import { Icon } from '../ui/index.ts'
import { useSession } from './SessionProvider.tsx'

export function ImpersonationBanner() {
  const { session, stopImpersonating } = useSession()
  const [stopping, setStopping] = useState(false)

  if (!session?.user || !session.impersonator) return null

  return (
    <div className="fl-impersonation-banner" role="status">
      <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
        <Icon name="eye" size={16} />
        <span>
          {msg('Viewing Folio as')} <strong>{session.user.name}</strong> (@{session.user.username})
          {' · '}
          <span style={{ opacity: 0.85 }}>{msg('Signed in as')} {session.impersonator.name}</span>
        </span>
      </div>
      <button
        type="button"
        disabled={stopping}
        onClick={() => {
          setStopping(true)
          void stopImpersonating()
            .then(() => notify.success(msg('Stopped impersonating')))
            .catch(() => {
              setStopping(false)
              notify.error(msg('Failed to stop impersonation'))
            })
        }}
      >
        {stopping ? msg('Stopping…') : msg('Stop impersonating')}
      </button>
    </div>
  )
}
