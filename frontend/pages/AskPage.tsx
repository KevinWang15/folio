import { AskAIPanel } from '../ai/AskAIDrawer.tsx'
import { Icon } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

export function AskPage() {
  return (
    <AppFrame
      topbarLeft={
        <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
          <Icon name="sparkles" size={16} style={{ color: 'var(--fl-accent)' }} />
          <strong>Ask Folio AI</strong>
        </div>
      }
    >
      <div style={{ maxWidth: 940, width: '100%', margin: '0 auto', flex: 1 }}>
        <AskAIPanel fullPage />
      </div>
    </AppFrame>
  )
}
