/**
 * Resolves a relative path such as `../shared/util.js` or `hooks.md` against the file it appears in.
 * Returns the `/`-joined path, or null when it climbs above the root or resolves to nothing.
 */
export function resolveRelativePath(fromFile: string, target: string): string | null {
  const parts = fromFile.split('/').slice(0, -1)
  for (const segment of target.split('/')) {
    if (!segment || segment === '.') continue
    if (segment === '..') {
      if (parts.length === 0) return null
      parts.pop()
    } else parts.push(segment)
  }
  return parts.length > 0 ? parts.join('/') : null
}
