import { msg } from '../../i18n/messages.ts'
import { Navigate, useParams } from 'react-router'
import { usePageTitle } from '../../lib/usePageTitle.ts'
import { EmptyState } from '../../ui/index.ts'
import { Topbar } from '../../workspace/AppFrame.tsx'
import { SectionLayout } from '../../workspace/Sections.tsx'
import { AuditSection } from './AuditSection.tsx'
import { BindingsSection } from './BindingsSection.tsx'
import { GroupsSection } from './GroupsSection.tsx'
import { OrganizationsSection } from './OrganizationsSection.tsx'
import { PolicySection } from './PolicySection.tsx'
import { RolesSection } from './RolesSection.tsx'
import { SearchSection } from './SearchSection.tsx'
import { useAdminSections, type AdminSectionId } from './sections.ts'
import { UsersSection } from './UsersSection.tsx'

const SECTION_VIEWS: Record<AdminSectionId, () => React.JSX.Element> = {
  users: UsersSection,
  groups: GroupsSection,
  organizations: OrganizationsSection,
  roles: RolesSection,
  bindings: BindingsSection,
  policy: PolicySection,
  audit: AuditSection,
  search: SearchSection,
}

export default function AdminPage() {
  const { section } = useParams()
  const sections = useAdminSections()
  usePageTitle(msg('Admin'))
  const title = <h1 className="fl-topbar__title">{msg('Admin')}</h1>

  if (!sections.length) return (
    <>
      <Topbar title={title} />
      <div className="fl-page">
        <EmptyState icon="lock" title={msg('No admin access')}
          description={msg('Your role does not include managing people, groups, organizations or access.')} />
      </div>
    </>
  )

  const current = sections.find(s => s.id === section)
  if (!current) return <Navigate to={'/admin/' + sections[0]!.id} replace />

  const View = SECTION_VIEWS[current.id]
  return (
    <>
      <Topbar title={title} />
      <SectionLayout basePath="/admin" sections={sections} label={msg('Admin sections')}>
        <View key={current.id} />
      </SectionLayout>
    </>
  )
}
