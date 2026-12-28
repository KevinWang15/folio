import { msg } from '../i18n/messages.ts'
import type { SharedPage } from '#shared/documents.ts'
import type { DocumentScope } from '#shared/capabilities.ts'

export function coverageLabel({ reach = 'self', excludedIds = [] }: DocumentScope) {
  const label = {
    self: msg('This page only'), children: msg('Direct subpages only'), descendants: msg('All subpages only'),
    subtree: msg('This page and all subpages'),
  }[reach]
  return excludedIds.length ? msg('{scope} · {count} excluded', { scope: label, count: excludedIds.length }) : label
}

// The server has already filtered inaccessible pages. Preserve sibling order.
export function pageRows(pages: SharedPage[], excludedIds: string[] = []) {
  const children = new Map<string | null, SharedPage[]>()
  for (const page of pages) {
    const branch = children.get(page.parentId) ?? []
    branch.push(page)
    children.set(page.parentId, branch)
  }
  const rows: (SharedPage & { depth: number; blocked: boolean; included: boolean })[] = []
  const stack = (children.get(null) ?? []).map(page => ({ page, depth: 0, blocked: false })).reverse()
  while (stack.length) {
    const { page, depth, blocked } = stack.pop()!
    const included = !blocked && !excludedIds.includes(page.id)
    rows.push({ ...page, depth, blocked, included })
    const branch = children.get(page.id) ?? []
    for (let i = branch.length - 1; i >= 0; i--) stack.push({ page: branch[i]!, depth: depth + 1, blocked: !included })
  }
  return rows
}
