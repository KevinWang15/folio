/**
 * Pure-TypeScript atomic hunk patcher (adapted from Codex apply_patch semantics):
 * lets AI assistants edit sections of long Markdown documents cleanly by quoting
 * small context hunks (optionally anchored with `@@ <heading>`) instead of rewriting
 * the entire document.
 */

interface PatchHunk {
  anchor: string | null
  lines: { kind: ' ' | '-' | '+'; text: string }[]
}

export type PatchResult = { ok: true; text: string; hunks: number } | { ok: false; error: string }

export const PATCH_MAX = 200_000
const BEGIN = '*** Begin Patch'
const END = '*** End Patch'

function parsePatch(patch: string): { hunks: PatchHunk[] } | { error: string } {
  if (patch.length > PATCH_MAX) {
    return { error: `A patch can be at most ${PATCH_MAX.toLocaleString('en-US')} characters` }
  }
  const lines = patch.replace(/\r\n?/g, '\n').split('\n')
  while (lines.length && lines[0]!.trim() === '') lines.shift()
  while (lines.length && lines.at(-1)!.trim() === '') lines.pop()
  if (lines[0]?.trim() !== BEGIN) return { error: `The patch must start with "${BEGIN}"` }
  if (lines.at(-1)?.trim() !== END || lines.length < 2) return { error: `The patch must end with "${END}"` }
  while (lines.length > 2 && (lines[1]!.trim() === BEGIN || /^\*\*\* Update File: /.test(lines[1]!))) lines.splice(1, 1)
  while (lines.length > 2 && lines.at(-2)!.trim() === END) lines.splice(-2, 1)

  const hunks: PatchHunk[] = []
  let current: PatchHunk | null = null
  for (let index = 1; index < lines.length - 1; index++) {
    const line = lines[index]!
    const where = `Patch line ${index + 1}`
    if (line.trimEnd() === '@@' || line.startsWith('@@ ')) {
      if (current && current.lines.length === 0) return { error: `${where}: the previous hunk has no lines` }
      current = { anchor: line.trimEnd() === '@@' ? null : line.slice(3), lines: [] }
      hunks.push(current)
      continue
    }
    if (!current) {
      current = { anchor: null, lines: [] }
      hunks.push(current)
    }
    if (line === '') {
      current.lines.push({ kind: ' ', text: '' })
      continue
    }
    if (line[0] === ' ' || line[0] === '-' || line[0] === '+') {
      current.lines.push({ kind: line[0], text: line.slice(1) })
    } else if (line.startsWith('***')) {
      return { error: `${where}: only the first line is "${BEGIN}" and the last "${END}"` }
    } else {
      current.lines.push({ kind: ' ', text: line })
    }
  }
  if (hunks.length === 0 || hunks.at(-1)!.lines.length === 0) {
    return { error: 'The patch has a hunk with no lines' }
  }
  return { hunks }
}

const TYPOGRAPHY: [RegExp, string][] = [
  [/[\u2010-\u2015\u2212]/g, '-'],
  [/[\u2018-\u201B]/g, "'"],
  [/[\u201C-\u201F]/g, '"'],
  [/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' '],
]

const LEVELS: ((line: string) => string)[] = [
  line => line,
  line => line.trimEnd(),
  line => line.trim(),
  line => TYPOGRAPHY.reduce((text, [pattern, plain]) => text.replace(pattern, plain), line.trim()),
]

interface Wanted { text: string; starts?: boolean }
const CUT = /\s*…\s*$/
const CUT_MIN = 20

const matches = (level: (line: string) => string, wanted: Wanted, line: string) =>
  wanted.starts
    ? level(line).startsWith(level(wanted.text.replace(CUT, '')))
    : level(line) === level(wanted.text)

function seek(lines: string[], pattern: Wanted[], start: number): { at: number; many: boolean } | null {
  for (const cut of [false, true]) {
    if (cut && !pattern.some(wanted => wanted.starts)) break
    const wanted = cut ? pattern : pattern.map(entry => ({ text: entry.text }))
    for (const level of LEVELS) {
      const found: number[] = []
      for (let at = start; at + wanted.length <= lines.length && found.length < 2; at++) {
        if (wanted.every((entry, offset) => matches(level, entry, lines[at + offset]!))) found.push(at)
      }
      if (found.length) return { at: found[0]!, many: found.length > 1 }
    }
  }
  return null
}

function closest(lines: string[], pattern: Wanted[], start: number): { at: number; matched: number } | null {
  const loose = LEVELS.at(-1)!
  let best: { at: number; matched: number } | null = null
  for (let at = start; at < lines.length; at++) {
    let matched = 0
    while (matched < pattern.length && at + matched < lines.length && matches(loose, pattern[matched]!, lines[at + matched]!)) {
      matched++
    }
    if (matched > 0 && (!best || matched > best.matched)) best = { at, matched }
  }
  return best
}

function within(lines: string[], anchor: string): number | 'many' | null {
  const loose = LEVELS.at(-1)!
  const wanted = loose(anchor)
  if (wanted.length < 3) return null
  const found = lines.flatMap((line, at) => (loose(line).includes(wanted) ? [at] : []))
  return found.length === 1 ? found[0]! : found.length ? 'many' : null
}

const quote = (lines: string[]) =>
  lines.slice(0, 3).map(line => JSON.stringify(line.slice(0, 100))).join(' / ') + (lines.length > 3 ? ' / …' : '')

export function excerpt(lines: string[], at: number, count = 6): string {
  return lines.slice(at, at + count).map((line, offset) => `${at + offset + 1}| ${line.slice(0, 160)}`).join('\n')
}

function nearest(lines: string[], wanted: string): number | null {
  const words = (line: string) => new Set(line.toLowerCase().match(/[\p{L}\p{N}_]{3,}/gu) ?? [])
  const target = words(wanted)
  let best: number | null = null
  let most = 0
  for (const [at, line] of lines.entries()) {
    let score = 0
    for (const word of words(line)) if (target.has(word)) score++
    if (score > most) {
      best = at
      most = score
    }
  }
  return best
}

export function applyPatch(text: string, patch: string): PatchResult {
  const parsed = parsePatch(patch)
  if ('error' in parsed) return { ok: false, error: parsed.error }
  const lines = text.replace(/\r\n?/g, '\n').split('\n')
  const replacements: { hunk: number; at: number; remove: number; insert: string[] }[] = []

  for (const [index, hunk] of parsed.hunks.entries()) {
    const which = `Hunk ${index + 1}`
    let from = 0
    let anchor: number | null = null
    if (hunk.anchor !== null) {
      const exactAnchor = seek(lines, [{ text: hunk.anchor }], 0)
      const found = exactAnchor
        ? (exactAnchor.many ? 'many' : exactAnchor.at)
        : within(lines, hunk.anchor)
      if (typeof found !== 'number') {
        const near = nearest(lines, hunk.anchor)
        const why = found === 'many'
          ? 'matches more than one line: give a more specific anchor or context'
          : 'is not a line of the text (give a complete line such as a heading)'
        return {
          ok: false,
          error: `${which}: its @@ line ${JSON.stringify(hunk.anchor.slice(0, 100))} ${why}.${near === null ? '' : ` Nearest:\n${excerpt(lines, near, 3)}`}`,
        }
      }
      anchor = found
      from = found
    }

    let ops = hunk.lines
    const oldOf = (of: typeof ops): Wanted[] =>
      of
        .filter(op => op.kind !== '+')
        .map(op =>
          op.kind === '-' && CUT.test(op.text) && op.text.replace(CUT, '').trim().length >= CUT_MIN
            ? { text: op.text, starts: true }
            : { text: op.text },
        )

    if (oldOf(ops).length === 0) {
      if (anchor !== null) {
        return { ok: false, error: `${which}: it only adds lines, so keep the context line they go before or after with a leading space.` }
      }
      replacements.push({
        hunk: index,
        at: lines.length - (lines.at(-1) === '' ? 1 : 0),
        remove: 0,
        insert: ops.map(op => op.text),
      })
      continue
    }

    const start = (of: typeof ops) => {
      if (anchor === null) return from
      const into = oldOf(of).findIndex(wanted => LEVELS.some(level => matches(level, wanted, lines[anchor!]!)))
      return Math.max(0, from - Math.max(0, into))
    }

    let found = seek(lines, oldOf(ops), start(ops))
    if (!found && ops.at(-1)?.kind === ' ' && ops.at(-1)!.text === '' && oldOf(ops.slice(0, -1)).length > 0) {
      ops = ops.slice(0, -1)
      found = seek(lines, oldOf(ops), start(ops))
    }
    const old = oldOf(ops)
    const texts = old.map(wanted => wanted.text)
    if (!found) {
      const partial = closest(lines, old, start(ops))
      if (partial && partial.matched >= 2) {
        const line = old[partial.matched]!.text
        return {
          ok: false,
          error: `${which}: first ${partial.matched} lines matched from line ${partial.at + 1}, but next line ${JSON.stringify(line.slice(0, 100))} did not match. Text there:\n${excerpt(lines, partial.at + partial.matched - 1, 4)}`,
        }
      }
      const near = anchor ?? nearest(lines, texts.find(line => line.trim()) ?? '')
      return {
        ok: false,
        error: `${which}: context/removed lines (${quote(texts)}) were not found${anchor === null ? '' : ' after @@ anchor'}.${near === null ? '' : ` Text near there:\n${excerpt(lines, near)}`}`,
      }
    }
    if (found.many) {
      return {
        ok: false,
        error: anchor === null
          ? `${which}: lines (${quote(texts)}) occur more than once; add an @@ heading anchor.`
          : `${which}: lines (${quote(texts)}) occur more than once after the @@ anchor; include more surrounding context lines.`,
      }
    }
    const insert: string[] = []
    let offset = 0
    for (const op of ops) {
      if (op.kind === ' ') insert.push(lines[found.at + offset]!)
      else if (op.kind === '+') insert.push(op.text)
      if (op.kind !== '+') offset++
    }
    replacements.push({ hunk: index, at: found.at, remove: old.length, insert })
  }

  replacements.sort((a, b) => a.at - b.at || a.remove - b.remove)
  for (let index = 1; index < replacements.length; index++) {
    const before = replacements[index - 1]!
    const after = replacements[index]!
    if (after.at < before.at + before.remove) {
      return {
        ok: false,
        error: `Hunks ${Math.min(before.hunk, after.hunk) + 1} and ${Math.max(before.hunk, after.hunk) + 1} overlap at line ${after.at + 1}; combine them into one hunk.`,
      }
    }
  }
  for (const { at, remove, insert } of [...replacements].reverse()) {
    lines.splice(at, remove, ...insert)
  }
  return { ok: true, text: lines.join('\n'), hunks: parsed.hunks.length }
}
