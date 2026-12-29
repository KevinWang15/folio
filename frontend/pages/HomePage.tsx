import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { DocumentList } from './DocumentList.tsx'
import { Invitations } from './InvitationsPage.tsx'
import { useSession } from '../session/SessionProvider.tsx'
import { NewPageButton } from '../workspace/NewPageButton.tsx'
import { usePageImport } from '../workspace/usePageImport.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'
import { useWorkspace } from '../workspace/WorkspaceProvider.tsx'

export function HomePage() {
  const { session } = useSession()
  const { spaces } = useWorkspace()
  const importing = usePageImport()

  usePageTitle(msg('Home'))

  // Pages made from Home go to your personal space, or the first space you can write to.
  const defaultSpace = spaces.find(s => s.kind === 'personal' && s.canCreateDoc) ?? spaces.find(s => s.canCreateDoc)

  return (
    <AppFrame
      topbarLeft={<h1 className="fl-topbar__title fl-home-title">{msg('Home')}</h1>}
      topbarRight={<NewPageButton space={defaultSpace} importing={importing} />}
    >
      {importing.ui}
      <div className="fl-page fl-drive" {...importing.bind(defaultSpace)}>
        <div className="fl-page__inner">
          {/* Accepting an invitation needs a person's own session, so a token session skips the check. */}
          {session?.user && !session.permissions && <Invitations key={session.user.id} />}
          <DocumentList view="home" />
        </div>
      </div>
    </AppFrame>
  )
}
