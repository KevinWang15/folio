import { msg } from '../i18n/messages.ts'
import { useEffect } from 'react'
import { Alert, Icon } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { driveViews } from '../workspace/driveViews.ts'
import { DocumentList } from './DocumentList.tsx'
import { Permissions } from './Permissions.tsx'

export function DrivePage({ view }: { view: keyof typeof driveViews }) {
  const { label, icon } = driveViews[view]
  useEffect(() => { document.title = label + ' — Folio' }, [label])
  return (
    <AppFrame topbarLeft={<h1 className="fl-topbar__title fl-drive-title"><Icon name={icon} size={18} />{label}</h1>}>
      <div className="fl-page fl-drive">
        <div className="fl-page__inner">
          {view === 'trash' && (
            <Alert tone="warning">
              {msg('Restore a parent page before its subpages. Permanently deleting a page also deletes its files and can’t be undone.')}</Alert>
          )}
          {view === 'permissions' ? <Permissions /> : <DocumentList view={view} />}
        </div>
      </div>
    </AppFrame>
  )
}
