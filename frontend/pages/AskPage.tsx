import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useEffect, useRef } from 'react'
import { useAskHost } from '../assistant/askHostContext.ts'
import { mayUseAi } from '#shared/session.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { EmptyState, LoadingStatus } from '../ui/index.ts'
import { Topbar } from '../workspace/AppFrame.tsx'

export function AskPage() {
  const { session } = useSession()
  const { acquireEmbeddedSlot } = useAskHost()
  const slotRef = useRef<HTMLDivElement>(null)
  const canUseAi = mayUseAi(session)

  usePageTitle(msg('Ask AI'))

  useEffect(() => {
    if (!canUseAi || !slotRef.current) return
    return acquireEmbeddedSlot(slotRef.current)
  }, [canUseAi, acquireEmbeddedSlot])

  return (
    <>
      <Topbar title={<h1 className="fl-topbar__title">{msg('Ask AI')}</h1>} />
      {canUseAi ? (
        <div ref={slotRef} className="fl-ai-slot">
          <LoadingStatus>{msg('Loading Folio AI…')}</LoadingStatus>
        </div>
      ) : (
        <div className="fl-page">
          <EmptyState
            icon="lock"
            title={msg('AI assistant is not enabled for your account')}
            description={msg('Ask an administrator to grant the ai.use capability to use Folio AI.')}
          />
        </div>
      )}
    </>
  )
}
