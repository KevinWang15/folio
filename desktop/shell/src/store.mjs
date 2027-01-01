// A small JSON file in the window's profile, read and merged on each change.
import { readFileSync, writeFileSync } from 'node:fs'

export function jsonFile(file) {
  const read = () => {
    try {
      return JSON.parse(readFileSync(file, 'utf8'))
    } catch {
      return {}
    }
  }
  return {
    read,
    write(patch) {
      try {
        writeFileSync(file, JSON.stringify({ ...read(), ...patch }))
      } catch {
        // Not kept; the next start does without.
      }
    },
  }
}
