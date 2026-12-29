import type { OrgTreeView } from '#shared/access.ts'
import { Field } from '../ui/index.ts'

/** Picks an organization node, shown by its path. Shows nothing until the tree has loaded. */
export function OrgSelect({ tree, label, hint, value, onChange, nodes = tree?.nodes }: {
  tree: OrgTreeView | undefined
  label: string
  hint?: string
  value: string
  onChange: (id: string) => void
  /** The nodes to offer, when not the whole tree. */
  nodes?: OrgTreeView['nodes']
}) {
  if (!tree || !nodes) return null
  return (
    <Field label={label} hint={hint}>
      <select className="fl-select" value={value} onChange={e => onChange(e.target.value)}>
        {nodes.map(n => <option key={n.id} value={n.id}>{n.path.join(' / ')}</option>)}
      </select>
    </Field>
  )
}
