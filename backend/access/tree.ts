export interface TreeNode {
  id: string
  parentId: string | null
  name: string
}

export class OrgTree {
  readonly root: TreeNode
  private readonly nodes = new Map<string, TreeNode>()
  private readonly children = new Map<string, TreeNode[]>()

  constructor(nodes: readonly TreeNode[]) {
    const root = nodes.find(node => node.parentId === null)
    if (!root) throw new Error('The organization tree has no root node')
    this.root = root
    for (const node of nodes) {
      this.nodes.set(node.id, node)
      if (node.parentId === null) continue
      this.children.set(node.parentId, [...(this.children.get(node.parentId) ?? []), node])
    }
    for (const siblings of this.children.values()) {
      siblings.sort((a, b) => a.name.localeCompare(b.name))
    }
  }

  get(id: string): TreeNode | undefined {
    return this.nodes.get(id)
  }

  has(id: string): boolean {
    return this.nodes.has(id)
  }

  all(): TreeNode[] {
    return [...this.nodes.values()]
  }

  childrenOf(id: string): TreeNode[] {
    return this.children.get(id) ?? []
  }

  path(id: string): TreeNode[] {
    const result: TreeNode[] = []
    for (
      let node = this.nodes.get(id);
      node;
      node = node.parentId === null ? undefined : this.nodes.get(node.parentId)
    ) {
      result.unshift(node)
    }
    return result
  }

  pathNames(id: string): string[] {
    return this.path(id).map(node => node.name)
  }

  isAncestorOrSelf(ancestorId: string, nodeId: string): boolean {
    return this.path(nodeId).some(node => node.id === ancestorId)
  }

  subtree(id: string): string[] {
    if (!this.nodes.has(id)) return []
    const result: string[] = []
    const stack = [id]
    while (stack.length > 0) {
      const current = stack.pop()!
      result.push(current)
      for (const child of this.childrenOf(current)) stack.push(child.id)
    }
    return result
  }
}
