/**
 * Folio's values in the browser's localStorage and sessionStorage, under keys named `folio.<name>`.
 * Browsers can block storage, as some private windows do: then reads find nothing and writes are skipped.
 */
type Area = 'local' | 'session'

const storage = (area: Area) => (area === 'local' ? localStorage : sessionStorage)

export function readStored(key: string, area: Area = 'local'): string | null {
  try {
    return storage(area).getItem(key)
  } catch {
    return null
  }
}

/** Stores `value` under `key`; `null` removes it. */
export function writeStored(key: string, value: string | null, area: Area = 'local'): void {
  try {
    if (value === null) storage(area).removeItem(key)
    else storage(area).setItem(key, value)
  } catch { /* Blocked: the value lasts only as long as this page. */ }
}
