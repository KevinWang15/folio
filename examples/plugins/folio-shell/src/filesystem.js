import { workspace } from '@folio/host'

// Spaces and pages as a read-only tree of folders: /<space>/<page>/<child>. Names are slugs of titles,
// numbered when two siblings would share one.
export function slug(text) {
  const base = String(text).toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')
  return base || 'untitled'
}

function named(items, title) {
  const used = new Map()
  return items.map(item => {
    const base = slug(title(item))
    const n = (used.get(base) ?? 0) + 1
    used.set(base, n)
    return { item, name: n === 1 ? base : `${base}-${n}` }
  })
}

export class Filesystem {
  constructor() {
    this.spaces = null
    this.trees = new Map()
  }

  async root() {
    this.spaces ??= named(await workspace.spaces(), s => s.name).map(({ item, name }) => ({
      kind: 'space', name, title: item.name, id: item.id, spaceId: item.id,
    }))
    return this.spaces
  }

  async children(node) {
    if (!node) return this.root()
    if (node.kind === 'space') {
      if (!this.trees.has(node.id)) this.trees.set(node.id, await workspace.tree(node.id))
      return this.pages(this.trees.get(node.id), node.id)
    }
    return this.pages(node.tree.children, node.spaceId)
  }

  pages(nodes, spaceId) {
    return named(nodes, n => n.title).map(({ item, name }) => ({
      kind: 'page', name, title: item.title, id: item.id, spaceId, tree: item,
    }))
  }

  /** Resolves `path` against `cwd` (an array of nodes from the root). Returns the new node array. */
  async resolve(cwd, path) {
    const parts = path.split('/').filter(Boolean)
    let stack = path.startsWith('/') ? [] : [...cwd]
    for (const part of parts) {
      if (part === '.') continue
      if (part === '..') { stack.pop(); continue }
      const found = (await this.children(stack.at(-1))).find(child => child.name === part)
      if (!found) throw new Error(`${path}: no such space or page`)
      stack = [...stack, found]
    }
    return stack
  }

  /** Forget cached trees, after creating a page. */
  refresh() {
    this.spaces = null
    this.trees.clear()
  }
}

export const pathOf = stack => '/' + stack.map(node => node.name).join('/')
