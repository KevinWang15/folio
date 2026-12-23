import { useCallback, useEffect, useMemo, useState } from 'react'
import { toast } from 'sonner'
import { ORG_PATH, type OrgNodeView, type OrgTreeView } from '#shared/access.ts'
import { api } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Badge, Button, Field, Icon, Modal } from '../ui/index.ts'
import { AppFrame } from '../workspace/AppFrame.tsx'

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

export function OrgPage() {
  const { canAnyOrg } = useSession()
  const [tree, setTree] = useState<OrgTreeView | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [createParent, setCreateParent] = useState<OrgNodeView | null>(null)
  const [newName, setNewName] = useState('')
  const [renameNode, setRenameNode] = useState<OrgNodeView | null>(null)
  const [renameVal, setRenameVal] = useState('')

  const canWrite = canAnyOrg('org.write')

  const load = useCallback(async () => {
    try {
      setTree(await api<OrgTreeView>(ORG_PATH))
      setError(null)
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load organization tree')
    }
  }, [])

  useEffect(() => {
    let active = true
    void Promise.resolve().then(() => { if (active) void load() })
    return () => { active = false }
  }, [load])

  const branches = useMemo(() => (tree ? buildOrgHierarchy(tree.nodes) : []), [tree])

  const renderBranch = (branch: OrgBranch, depth = 0) => (
    <div key={branch.node.id} style={{ marginLeft: depth * 22, marginTop: 8 }}>
      <div
        className="fl-card"
        style={{ padding: '10px 14px', display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 12 }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
          <Icon name="org" size={16} style={{ color: 'var(--fl-accent)' }} />
          <div>
            <strong>{branch.node.name}</strong>
            <div className="fl-faint" style={{ fontSize: '0.76rem' }}>
              {branch.node.path.join(' / ')}
            </div>
          </div>
          <Badge>{branch.node.memberCount} member(s)</Badge>
          <Badge tone="accent">{branch.node.spaceCount} space(s)</Badge>
        </div>
        {canWrite && (
          <div style={{ display: 'flex', gap: 6 }}>
            <Button
              size="sm"
              icon="plus"
              onClick={() => {
                setCreateParent(branch.node)
                setNewName('')
              }}
            >
              Add Child
            </Button>
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setRenameNode(branch.node)
                setRenameVal(branch.node.name)
              }}
            >
              Rename
            </Button>
            {branch.node.parentId && branch.children.length === 0 && (
              <Button
                size="sm"
                variant="danger"
                onClick={async () => {
                  try {
                    await api(`${ORG_PATH}/nodes/${branch.node.id}`, { method: 'DELETE' })
                    toast.success(`Deleted ${branch.node.name}`)
                    await load()
                  } catch (err) {
                    toast.error(err instanceof Error ? err.message : 'Cannot delete org node')
                  }
                }}
              >
                Delete
              </Button>
            )}
          </div>
        )}
      </div>
      {branch.children.map(child => renderBranch(child, depth + 1))}
    </div>
  )

  return (
    <AppFrame topbarLeft={<strong>Organization Hierarchy</strong>}>
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 920 }}>
          <div>
            <h1>Organization Tree</h1>
            <p className="fl-muted fl-small">
              Users and Wiki spaces belong to organization nodes. Bindings with <code>self</code>, <code>descendants</code>, or <code>ancestors</code> reach cascade automatically along this tree.
            </p>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
          <div>{branches.map(b => renderBranch(b))}</div>
        </div>
      </div>

      <Modal
        open={Boolean(createParent)}
        onClose={() => setCreateParent(null)}
        title={createParent ? `Add Sub-Department under ${createParent.name}` : 'Add Department'}
        footer={
          <>
            <Button onClick={() => setCreateParent(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!newName.trim()}
              onClick={async () => {
                if (!createParent) return
                try {
                  await api(`${ORG_PATH}/nodes`, {
                    method: 'POST',
                    body: { parentId: createParent.id, name: newName.trim() },
                  })
                  setCreateParent(null)
                  toast.success('Department created')
                  await load()
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Failed to create department')
                }
              }}
            >
              Create
            </Button>
          </>
        }
      >
        <Field label="Department Name">
          <input className="fl-input" value={newName} onChange={e => setNewName(e.target.value)} placeholder="e.g. AI Research" autoFocus />
        </Field>
      </Modal>

      <Modal
        open={Boolean(renameNode)}
        onClose={() => setRenameNode(null)}
        title="Rename Department"
        footer={
          <>
            <Button onClick={() => setRenameNode(null)}>Cancel</Button>
            <Button
              variant="primary"
              disabled={!renameVal.trim()}
              onClick={async () => {
                if (!renameNode) return
                try {
                  await api(`${ORG_PATH}/nodes/${renameNode.id}`, {
                    method: 'PATCH',
                    body: { name: renameVal.trim() },
                  })
                  setRenameNode(null)
                  toast.success('Department renamed')
                  await load()
                } catch (err) {
                  toast.error(err instanceof Error ? err.message : 'Rename failed')
                }
              }}
            >
              Save
            </Button>
          </>
        }
      >
        <Field label="Name">
          <input className="fl-input" value={renameVal} onChange={e => setRenameVal(e.target.value)} autoFocus />
        </Field>
      </Modal>
    </AppFrame>
  )
}
