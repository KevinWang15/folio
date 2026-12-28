import type { VersionDiffResponse } from '#shared/documents.ts'

// Unchanged lines more than CONTEXT away from a change collapse into one gap row.
const CONTEXT = 3
type DiffRow = VersionDiffResponse['lines'][number] | { type: 'gap'; count: number }

export function diffHunks(lines: VersionDiffResponse['lines']): DiffRow[] {
  const changed = lines.map(line => line.type !== 'context')
  const keep = lines.map((_, i) => changed.slice(Math.max(0, i - CONTEXT), i + CONTEXT + 1).some(Boolean))
  const rows: DiffRow[] = []
  for (const [i, line] of lines.entries()) {
    if (keep[i]) rows.push(line)
    else if (rows.at(-1)?.type === 'gap') (rows.at(-1) as { count: number }).count++
    else rows.push({ type: 'gap', count: 1 })
  }
  return rows
}
