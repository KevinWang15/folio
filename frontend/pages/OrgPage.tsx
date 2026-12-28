import { usePageTitle } from '../lib/usePageTitle.ts'
import { msg } from '../i18n/messages.ts'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { useSearchParams } from 'react-router'
import { notify } from '../lib/notify.ts'
import { ORG_PATH, type OrgNodeView, type OrgTreeView } from '#shared/access.ts'
import { api, ApiError } from '../api.ts'
import { useSession } from '../session/SessionProvider.tsx'
import { Alert, Badge, Button, confirm, Field, Icon, LoadingStatus, Modal } from '../ui/index.ts'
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

function collectDescendantIds(branch: OrgBranch, out = new Set<string>()): Set<string> {
  out.add(branch.node.id)
  for (const child of branch.children) collectDescendantIds(child, out)
  return out
}

export default function OrgPage() {
  const { canAnyOrg } = useSession()
  const [searchParams] = useSearchParams()
  const highlightNodeId = searchParams.get('node')

  const [tree, setTree] = useState<OrgTreeView | null>(null)
  const [error, setError] = useState<string | null>(null)

  const [createParent, setCreateParent] = useState<OrgNodeView | null>(null)
  const [newName, setNewName] = useState('')
  const [createError, setCreateError] = useState<string | null>(null)

  const [renameNode, setRenameNode] = useState<OrgNodeView | null>(null)
  const [renameVal, setRenameVal] = useState('')
  const [renameError, setRenameError] = useState<string | null>(null)

  const [moveBranch, setMoveBranch] = useState<OrgBranch | null>(null)
  const [moveTargetId, setMoveTargetId] = useState('')
  const [moveError, setMoveError] = useState<string | null>(null)

  const canWriteAny = canAnyOrg('org.write')

  usePageTitle(msg('Organizations'))

  const load = useCallback(async (signal?: AbortSignal) => {
    try {
      const data = await api<OrgTreeView>(ORG_PATH, { signal })
      if (!signal?.aborted) {
        setTree(data)
        setError(null)
      }
    } catch (err) {
      if (!signal?.aborted) {
        setError(err instanceof Error ? err.message : msg('Failed to load organization tree'))
      }
    }
  }, [])

  useEffect(() => {
    const abort = new AbortController()
    void Promise.resolve().then(() => { if (!abort.signal.aborted) void load(abort.signal) })
    return () => abort.abort()
  }, [load])

  useEffect(() => {
    if (!highlightNodeId || !tree) return
    const el = document.getElementById(`org-node-${highlightNodeId}`)
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'center' })
    }
  }, [highlightNodeId, tree])

  const branches = useMemo(() => (tree ? buildOrgHierarchy(tree.nodes) : []), [tree])

  const validMoveParents = useMemo(() => {
    if (!moveBranch || !tree) return []
    const blocked = collectDescendantIds(moveBranch)
    return tree.nodes.filter(n => !blocked.has(n.id) && n.id !== moveBranch.node.parentId)
  }, [moveBranch, tree])

  const renderBranch = (branch: OrgBranch, depth = 0) => {
    const canEditNode = canWriteAny && branch.node.writable !== false
    const isHighlighted = highlightNodeId === branch.node.id
    return (
      <div key={branch.node.id} id={`org-node-${branch.node.id}`} style={{ marginTop: depth === 0 ? 0 : 8 }}>
        <div
          className={`fl-card${isHighlighted ? ' fl-revealed' : ''}`}
          style={{
            padding: '10px 14px',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: 12,
            flexWrap: 'wrap',
            borderColor: isHighlighted ? 'var(--fl-accent)' : undefined,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <Icon name="org" size={16} style={{ color: 'var(--fl-accent)' }} />
            <div>
              <strong>{branch.node.name}</strong>
              <div className="fl-faint" style={{ fontSize: '0.76rem' }}>
                {branch.node.path.join(' / ')}
              </div>
            </div>
            <Badge>{msg('{count, plural, one {# member} other {# members}}', { count: branch.node.memberCount })}</Badge>
            <Badge tone="accent">{msg('{count, plural, one {# space} other {# spaces}}', { count: branch.node.spaceCount })}</Badge>
          </div>
          {canEditNode && (
            <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
              <Button
                size="sm"
                icon="plus"
                onClick={() => {
                  setCreateParent(branch.node)
                  setNewName('')
                  setCreateError(null)
                }}
              >
                {msg('Add Child')}</Button>
              <Button
                size="sm"
                variant="ghost"
                onClick={() => {
                  setRenameNode(branch.node)
                  setRenameVal(branch.node.name)
                  setRenameError(null)
                }}
              >
                {msg('Rename')}</Button>
              {branch.node.parentId && (
                <Button
                  size="sm"
                  variant="ghost"
                  icon="move"
                  onClick={() => {
                    const blocked = collectDescendantIds(branch)
                    const candidates = (tree?.nodes ?? []).filter(n => !blocked.has(n.id) && n.id !== branch.node.parentId)
                    setMoveBranch(branch)
                    setMoveTargetId(candidates[0]?.id ?? '')
                    setMoveError(null)
                  }}
                >
                  {msg('Move')}</Button>
              )}
              {branch.node.parentId && branch.children.length === 0 && (
                <Button
                  size="sm"
                  variant="danger"
                  onClick={async () => {
                    const ok = await confirm({
                      title: msg('Delete department'),
                      message: msg('Delete organization node "{name}"? Nodes with members or spaces must be reassigned first.', { name: branch.node.name }),
                      confirmLabel: msg('Delete'),
                      tone: 'danger',
                    })
                    if (!ok) return
                    try {
                      await api(`${ORG_PATH}/nodes/${branch.node.id}`, { method: 'DELETE' })
                      notify.success(msg('Deleted {name}', { name: branch.node.name }))
                      await load()
                    } catch (err) {
                      notify.error(err instanceof Error ? err.message : msg('Cannot delete org node'))
                    }
                  }}
                >
                  {msg('Delete')}</Button>
              )}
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
    <AppFrame topbarLeft={<strong>{msg('Organization Hierarchy')}</strong>}>
      <div className="fl-page">
        <div className="fl-page__inner" style={{ maxWidth: 920 }}>
          <div>
            <h1>{msg('Organization Tree')}</h1>
            <p className="fl-muted fl-small">
              {msg('Users and spaces belong to departments. Role bindings can apply to a department, its descendants or its ancestors.')}
            </p>
          </div>
          {error && <Alert tone="danger">{error}</Alert>}
          {!tree && !error ? <LoadingStatus>{msg('Loading departments…')}</LoadingStatus> : <div>{branches.map(b => renderBranch(b))}</div>}
        </div>
      </div>

      <Modal
        open={Boolean(createParent)}
        onClose={() => setCreateParent(null)}
        title={createParent ? msg('Add Sub-Department under {name}', { name: createParent.name }) : msg('Add Department')}
        footer={
          <>
            <Button onClick={() => setCreateParent(null)}>{msg('Cancel')}</Button>
            <Button
              variant="primary"
              disabled={!newName.trim()}
              actionKey={`new-department:${createParent?.id}`}
              onClick={async () => {
                if (!createParent) return
                setCreateError(null)
                try {
                  await api(`${ORG_PATH}/nodes`, {
                    method: 'POST',
                    body: { parentId: createParent.id, name: newName.trim() },
                  })
                  setCreateParent(null)
                  notify.success(msg('Department created'))
                  await load()
                } catch (err) {
                  setCreateError(err instanceof ApiError ? err.message : msg('Failed to create department.'))
                }
              }}
            >
              {msg('Create')}</Button>
          </>
        }
      >
        {createError && <Alert tone="danger">{createError}</Alert>}
        <Field label={msg('Department Name')}>
          <input className="fl-input" value={newName} onChange={e => setNewName(e.target.value)} placeholder={msg('e.g. AI Research')} autoFocus />
        </Field>
      </Modal>

      <Modal
        open={Boolean(renameNode)}
        onClose={() => setRenameNode(null)}
        title={msg('Rename Department')}
        footer={
          <>
            <Button onClick={() => setRenameNode(null)}>{msg('Cancel')}</Button>
            <Button
              variant="primary"
              disabled={!renameVal.trim()}
              actionKey={`edit-department:${renameNode?.id}`}
              onClick={async () => {
                if (!renameNode) return
                setRenameError(null)
                try {
                  await api(`${ORG_PATH}/nodes/${renameNode.id}`, {
                    method: 'PATCH',
                    body: { name: renameVal.trim() },
                  })
                  setRenameNode(null)
                  notify.success(msg('Department renamed'))
                  await load()
                } catch (err) {
                  setRenameError(err instanceof ApiError ? err.message : msg('Rename failed.'))
                }
              }}
            >
              {msg('Save')}</Button>
          </>
        }
      >
        {renameError && <Alert tone="danger">{renameError}</Alert>}
        <Field label={msg('Name')}>
          <input className="fl-input" value={renameVal} onChange={e => setRenameVal(e.target.value)} autoFocus />
        </Field>
      </Modal>

      <Modal
        open={Boolean(moveBranch)}
        onClose={() => setMoveBranch(null)}
        title={moveBranch ? msg('Move "{name}"', { name: moveBranch.node.name }) : msg('Move Department')}
        footer={
          <>
            <Button onClick={() => setMoveBranch(null)}>{msg('Cancel')}</Button>
            <Button
              variant="primary"
              disabled={!moveTargetId}
              actionKey={`edit-department:${moveBranch?.node.id}`}
              onClick={async () => {
                if (!moveBranch || !moveTargetId) return
                setMoveError(null)
                try {
                  await api(`${ORG_PATH}/nodes/${moveBranch.node.id}`, {
                    method: 'PATCH',
                    body: { parentId: moveTargetId },
                  })
                  setMoveBranch(null)
                  notify.success(msg('Department moved'))
                  await load()
                } catch (err) {
                  setMoveError(err instanceof ApiError ? err.message : msg('Move failed.'))
                }
              }}
            >
              {msg('Move Department')}</Button>
          </>
        }
      >
        {moveError && <Alert tone="danger">{moveError}</Alert>}
        {validMoveParents.length === 0 ? (
          <p className="fl-muted fl-small">{msg('No other valid parent nodes available.')}</p>
        ) : (
          <Field label={msg('New Parent Organization Node')}>
            <select className="fl-select" value={moveTargetId} onChange={e => setMoveTargetId(e.target.value)}>
              {validMoveParents.map(n => (
                <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>
              ))}
            </select>
          </Field>
        )}
      </Modal>
    </AppFrame>
  )
}
