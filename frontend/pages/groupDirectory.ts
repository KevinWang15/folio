import type { GroupView } from '#shared/access.ts'

/** A group match shows its full roster. A person match shows only those people. */
export function groupDirectory(groups: readonly GroupView[], search: string) {
  const query = search.trim().toLowerCase()
  const matches = (text: string) => text.toLowerCase().includes(query)
  return groups.flatMap(group => {
    const whole = !query || matches(group.name)
    const members = (group.members ?? []).filter(m => whole || matches(m.name) || matches('@' + m.username))
    if (!whole && !members.length) return []
    // Keep the server's name order within each role.
    members.sort((a, b) => Number(b.isManager) - Number(a.isManager))
    return [{ group, members }]
  })
}
