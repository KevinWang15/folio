import { useState } from 'react'
import { toast } from 'sonner'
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
          Viewing Folio as <strong>{session.user.name}</strong> (@{session.user.username})
          {' · '}
          <span style={{ opacity: 0.85 }}>Signed in as {session.impersonator.name}</span>
        </span>
      </div>
      <button
        type="button"
        disabled={stopping}
        onClick={() => {
          setStopping(true)
          void stopImpersonating()
            .then(() => toast.success('Stopped impersonating'))
            .catch(() => {
              setStopping(false)
              toast.error('Failed to stop impersonation')
            })
        }}
      >
        {stopping ? 'Stopping…' : 'Stop impersonating'}
      </button>
    </div>
  )
}
