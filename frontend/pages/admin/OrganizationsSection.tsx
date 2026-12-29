import { msg } from '../../i18n/messages.ts'
import { useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { ORG_PATH, type OrgNodeView, type OrgTreeView } from '#shared/access.ts'
import { api } from '../../api.ts'
import { notify } from '../../lib/notify.ts'
import { useResource } from '../../lib/useResource.ts'
import { cx } from '../../lib/utils.ts'
import { useSession } from '../../session/SessionProvider.tsx'
import { Badge, confirm, Field, Icon, IconButton, MenuButton } from '../../ui/index.ts'
import { FormDialog } from '../../workspace/FormDialog.tsx'
import { OrgSelect } from '../../workspace/OrgSelect.tsx'
import { Loaded, PageSection } from '../../workspace/Sections.tsx'

interface OrgBranch {
  node: OrgNodeView
  children: OrgBranch[]
}

function buildOrgHierarchy(nodes: readonly OrgNodeView[]): OrgBranch[] {
  const map = new Map<string, OrgBranch>()
  for (const node of nodes) map.set(node.id, { node, children: [] })
  const roots: OrgBranch[] = []
  for (const branch of map.values()) {
    const parent = branch.node.parentId ? map.get(branch.node.parentId) : undefined
    if (parent) parent.children.push(branch)
    else roots.push(branch)
  }
  return roots
}

function collectDescendantIds(branch: OrgBranch, out = new Set<string>()): Set<string> {
  out.add(branch.node.id)
  for (const child of branch.children) collectDescendantIds(child, out)
  return out
}

type Dialog =
  | { kind: 'create' | 'rename'; node: OrgNodeView }
  | { kind: 'move'; branch: OrgBranch }

/** Where a branch can move: anywhere outside itself, except where it already is. */
function moveTargets(tree: OrgTreeView, branch: OrgBranch) {
  const blocked = collectDescendantIds(branch)
  return tree.nodes.filter(n => !blocked.has(n.id) && n.id !== branch.node.parentId)
}

export function OrganizationsSection() {
  const { canAnyOrg } = useSession()
  const [searchParams] = useSearchParams()
  const highlightNodeId = searchParams.get('node')
  const org = useResource<OrgTreeView>(ORG_PATH, { failure: msg('Failed to load organization tree') })
  const tree = org.data
  const [dialog, setDialog] = useState<Dialog | null>(null)
  const canWriteAny = canAnyOrg('org.write')

  useEffect(() => {
    if (!highlightNodeId || !tree) return
    document.getElementById(`org-node-${highlightNodeId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' })
  }, [highlightNodeId, tree])

  const branches = useMemo(() => (tree ? buildOrgHierarchy(tree.nodes) : []), [tree])
  const close = () => setDialog(null)
  const saved = (message: string) => {
    close()
    notify.success(message)
    org.reload()
  }

  const renderBranch = (branch: OrgBranch, depth = 0) => {
    const canEditNode = canWriteAny && branch.node.writable !== false
    const isHighlighted = highlightNodeId === branch.node.id
    return (
      <div key={branch.node.id} id={`org-node-${branch.node.id}`} className="fl-org-branch" data-root={depth === 0 || undefined}>
        <div className={cx('fl-card fl-org-node', isHighlighted && 'fl-revealed is-highlighted')}>
          <div className="fl-org-node__name">
            <Icon name="org" size={16} />
            <strong>{branch.node.name}</strong>
            <Badge>{msg('{count, plural, one {# member} other {# members}}', { count: branch.node.memberCount })}</Badge>
            <Badge tone="accent">{msg('{count, plural, one {# space} other {# spaces}}', { count: branch.node.spaceCount })}</Badge>
          </div>
          {canEditNode && (
            <div className="fl-org-node__actions">
              <IconButton
                size="sm"
                icon="plus"
                label={msg('Add sub-department to {name}', { name: branch.node.name })}
                onClick={() => setDialog({ kind: 'create', node: branch.node })}
              />
              <MenuButton size="sm" label={msg('Actions for {name}', { name: branch.node.name })} actionKey={'org:' + branch.node.id} entries={[
                { kind: 'item', id: 'rename', icon: 'edit', label: msg('Rename'), onSelect: () => setDialog({ kind: 'rename', node: branch.node }) },
                ...(branch.node.parentId ? [{
                  kind: 'item' as const, id: 'move', icon: 'move' as const, label: msg('Move to…'),
                  onSelect: () => setDialog({ kind: 'move', branch }),
                }] : []),
                ...(branch.node.parentId && !branch.children.length ? [{ kind: 'sep' as const, id: 'sep' }, {
                  kind: 'item' as const, id: 'delete', icon: 'trash' as const, label: msg('Delete'), danger: true,
                  onSelect: async () => {
                    const ok = await confirm({
                      title: msg('Delete department'),
                      message: msg('Delete organization node “{name}”? Nodes with members or spaces must be reassigned first.', { name: branch.node.name }),
                      confirmLabel: msg('Delete'),
                      tone: 'danger',
                    })
                    if (!ok) return
                    await api(`${ORG_PATH}/nodes/${branch.node.id}`, { method: 'DELETE' })
                    notify.success(msg('Deleted {name}', { name: branch.node.name }))
                    org.reload()
                  },
                }] : []),
              ]} />
            </div>
          )}
        </div>
        {branch.children.length > 0 && (
          <div className="fl-org-children">
            {branch.children.map(child => renderBranch(child, depth + 1))}
          </div>
        )}
      </div>
    )
  }

  return (
    <PageSection title={msg('Organizations')}
      description={msg('Users and spaces belong to departments. Role bindings can apply to a department, its descendants or its ancestors.')}>
      <Loaded error={org.error} loading={!tree} retry={org.reload} label={msg('Loading departments…')}>
        {() => <div>{branches.map(b => renderBranch(b))}</div>}
      </Loaded>
      {dialog?.kind === 'create' && <CreateDepartment parent={dialog.node} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'rename' && <RenameDepartment node={dialog.node} onClose={close} onSaved={saved} />}
      {dialog?.kind === 'move' && tree && <MoveDepartment tree={tree} branch={dialog.branch} onClose={close} onSaved={saved} />}
    </PageSection>
  )
}

interface DepartmentDialogProps {
  onClose: () => void
  onSaved: (message: string) => void
}

function CreateDepartment({ parent, onClose, onSaved }: DepartmentDialogProps & { parent: OrgNodeView }) {
  const [name, setName] = useState('')
  return (
    <FormDialog title={msg('Add sub-department under {name}', { name: parent.name })} submitLabel={msg('Create')}
      actionKey={`new-department:${parent.id}`} disabled={!name.trim()} onClose={onClose} submit={async () => {
        await api(`${ORG_PATH}/nodes`, { method: 'POST', body: { parentId: parent.id, name: name.trim() } })
        onSaved(msg('Department created'))
      }}>
      <Field label={msg('Department name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} placeholder={msg('e.g. AI Research')} />
      </Field>
    </FormDialog>
  )
}

function RenameDepartment({ node, onClose, onSaved }: DepartmentDialogProps & { node: OrgNodeView }) {
  const [name, setName] = useState(node.name)
  return (
    <FormDialog title={msg('Rename department')} submitLabel={msg('Save')}
      actionKey={`edit-department:${node.id}`} disabled={!name.trim()} onClose={onClose} submit={async () => {
        await api(`${ORG_PATH}/nodes/${node.id}`, { method: 'PATCH', body: { name: name.trim() } })
        onSaved(msg('Department renamed'))
      }}>
      <Field label={msg('Name')}>
        <input className="fl-input" value={name} onChange={e => setName(e.target.value)} />
      </Field>
    </FormDialog>
  )
}

function MoveDepartment({ tree, branch, onClose, onSaved }: DepartmentDialogProps & { tree: OrgTreeView; branch: OrgBranch }) {
  const targets = moveTargets(tree, branch)
  const [parentId, setParentId] = useState(targets[0]?.id ?? '')
  return (
    <FormDialog title={msg('Move “{name}”', { name: branch.node.name })} submitLabel={msg('Move department')}
      actionKey={`edit-department:${branch.node.id}`} disabled={!parentId} onClose={onClose} submit={async () => {
        await api(`${ORG_PATH}/nodes/${branch.node.id}`, { method: 'PATCH', body: { parentId } })
        onSaved(msg('Department moved'))
      }}>
      {targets.length === 0
        ? <p className="fl-muted fl-small">{msg('No other valid parent nodes available.')}</p>
        : <OrgSelect tree={tree} nodes={targets} label={msg('New parent organization node')} value={parentId} onChange={setParentId} />}
    </FormDialog>
  )
}
