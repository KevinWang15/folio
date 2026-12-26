import { useEffect, useRef } from 'react'
import { useAskHost } from '../assistant/askHost.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { EmptyState, Icon, LoadingStatus } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function AskPage() {
  const { session } = useSession()
  const { acquireEmbeddedSlot } = useAskHost()
  const slotRef = useRef<HTMLDivElement>(null)
  const canUseAi = Boolean(session?.abilities.global.includes('ai.use'))

  useEffect(() => {
    document.title = 'Ask AI · Folio'
  }, [])

  useEffect(() => {
    if (!canUseAi || !slotRef.current) return
    return acquireEmbeddedSlot(slotRef.current)
  }, [canUseAi, acquireEmbeddedSlot])

  return (
    <AppFrame
      topbarLeft={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="sparkles" size={16} style={{ color: 'var(--fl-accent)' }} />
          <strong>Ask Folio AI</strong>
        </div>
      }
    >
      {canUseAi ? (
        <div ref={slotRef} className="fl-ai-slot">
          <LoadingStatus>Loading Folio AI…</LoadingStatus>
        </div>
      ) : (
        <div className="fl-page">
          <EmptyState
            icon="lock"
            title="AI assistant is not enabled for your account"
            description="Ask an administrator to grant the ai.use capability to use Folio AI."
          />
        </div>
      )}
    </AppFrame>
  )
}
