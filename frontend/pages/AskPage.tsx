import { useEffect } from 'react'
import { EmbeddedAssistantView } from '../assistant/FolioAssistant.tsx'
import { closeAssistant, FOLIO_ASSISTANT_ID } from '../assistant/owner.ts'
import { Icon } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function AskPage() {
  // Close the floating overlay while viewing the full-page embedded assistant so they never duplicate.
  useEffect(() => {
    closeAssistant(FOLIO_ASSISTANT_ID)
  }, [])

  return (
    <AppFrame
      topbarLeft={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="sparkles" size={16} style={{ color: 'var(--fl-accent)' }} />
          <strong>Ask Folio AI</strong>
        </div>
      }
    >
      <EmbeddedAssistantView />
    </AppFrame>
  )
}
