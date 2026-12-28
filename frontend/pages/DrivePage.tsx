import { usePageTitle } from '../lib/usePageTitle.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { driveViews, type DrivePath } from '../workspace/driveViews.ts'
import { DocumentList } from './DocumentList.tsx'
import { Permissions } from './Permissions.tsx'

export function DrivePage({ view }: { view: DrivePath }) {
  const { label } = driveViews[view]
  usePageTitle(label)
  return (
    <AppFrame topbarLeft={<h1 className="fl-topbar__title">{label}</h1>}>
      <div className="fl-page fl-drive">
        <div className="fl-page__inner">
          {view === 'permissions' ? <Permissions /> : <DocumentList view={view} />}
        </div>
      </div>
    </AppFrame>
  )
}
