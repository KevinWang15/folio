import { msg } from '../../i18n/messages.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import type { IconName } from '../../ui/icons.ts'

export type AdminSectionId = 'users' | 'groups' | 'organizations' | 'roles' | 'bindings' | 'policy' | 'audit' | 'search'

type Session = ReturnType<typeof useSession>

const managesBindings = ({ canGlobal, canAnyOrg }: Session) =>
  canGlobal('global-binding.read') || canAnyOrg('org-binding.read')

// Each section appears only for people who can manage something in it.
// Read capabilities that every member holds for sharing pickers do not count.
const SECTIONS: { id: AdminSectionId; label: () => string; icon: IconName; visible: (s: Session) => boolean }[] = [
  { id: 'users', label: () => msg('Users'), icon: 'user', visible: s => s.canGlobal('user.read') },
  { id: 'groups', label: () => msg('Groups'), icon: 'users', visible: s => s.canGlobal('group.read') || !!s.session?.canReadManagedGroups },
  { id: 'organizations', label: () => msg('Organizations'), icon: 'org', visible: s => s.canAnyOrg('org.write') || s.canGlobal('user.read') },
  { id: 'roles', label: () => msg('Roles'), icon: 'shield', visible: s => s.canGlobal('role.write') || managesBindings(s) },
  { id: 'bindings', label: () => msg('Role bindings'), icon: 'key', visible: managesBindings },
  { id: 'policy', label: () => msg('Policy explainer'), icon: 'check', visible: managesBindings },
  { id: 'audit', label: () => msg('Audit log'), icon: 'history', visible: s => s.canGlobal('audit.read') },
  { id: 'search', label: () => msg('Search index'), icon: 'search', visible: s => s.canGlobal('search.reindex') },
]

export function useAdminSections() {
  const session = useSession()
  if (!session.session?.user) return []
  return SECTIONS.filter(section => section.visible(session)).map(({ id, label, icon }) => ({ id, label: label(), icon }))
}

// Earlier admin URLs and Access tabs.
export const LEGACY_SECTIONS: Record<string, AdminSectionId> = {
  access: 'users', org: 'organizations', explain: 'policy',
}
