import { msg } from '../i18n/messages.ts'
import { notify } from '../lib/notify.ts'
import { ActionButton, Icon } from '../ui/index.ts'
import { useSession } from './SessionProvider.tsx'

export function ImpersonationBanner() {
  const { session, stopImpersonating } = useSession()

  if (!session?.user || !session.impersonator) return null

  return (
    <div className="fl-impersonation-banner" role="status">
      <div className="fl-row">
        <Icon name="eye" size={16} />
        <span>
          {msg('Viewing Folio as {name} (@{username})', { name: session.user.name, username: session.user.username })}
          {' · '}
          <span className="fl-impersonation-banner__by">{msg('Signed in as {name}', { name: session.impersonator.name })}</span>
        </span>
      </div>
      {/* On success the page reloads, so the button stays busy until then. */}
      <ActionButton onClick={() => stopImpersonating().catch(() => notify.error(msg('Failed to stop impersonation')))}>
        {msg('Stop impersonating')}
      </ActionButton>
    </div>
  )
}
